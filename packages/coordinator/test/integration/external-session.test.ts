// @module-tag slow
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Session, sessionInScope, type TreeRow } from "@pifi/protocol";
import {
  fixtureExtensionPath,
  makePiEnv,
  type PiEnv,
  piBin,
  skipRealPi,
} from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { Integration, sleep, steps, waitFor, waitForValue } from "./harness.js";

const runtimeRoot = new URL("../../../pi-runtime/", import.meta.url);
const extension = fileURLToPath(new URL("dist/bridge/pifi-terminal.js", runtimeRoot));
let pty: typeof import("node-pty") | null = null;
try {
  pty = createRequire(fileURLToPath(new URL("package.json", runtimeRoot)))("node-pty");
} catch {
  // no terminal sessions on this machine
}
const supported = !skipRealPi && pty !== null;
const existingIt = it.skipIf(!supported);
const realPiIt = it.skipIf(skipRealPi);

async function stopPty(proc: import("node-pty").IPty, exited: Promise<void>): Promise<void> {
  const done = exited.then(() => true);
  for (const [signal, timeoutMs] of [
    ["SIGTERM", 3000],
    ["SIGKILL", 2000],
  ] as const) {
    try {
      proc.kill(signal);
    } catch {
      // The process may have exited; still require its exit notification.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      if (await Promise.race([done, timedOut])) return;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`External Pi PTY (PID ${proc.pid}) did not exit after SIGKILL`);
}

/** A Pi the user starts by hand in their own terminal (here a pty), with the extension loaded. */
describe("a Pi started in your own terminal", { timeout: 180_000 }, () => {
  let env: Integration;
  let proc: import("node-pty").IPty | null = null;
  let exited: Promise<void> | undefined;
  let externalPi: PiEnv | undefined;

  function trackExit(terminal: import("node-pty").IPty): void {
    exited = new Promise((resolve) => {
      terminal.onExit(() => {
        if (proc === terminal) exited = undefined;
        resolve();
      });
    });
  }

  afterEach(async () => {
    try {
      if (proc && exited) await stopPty(proc, exited);
    } finally {
      try {
        await env?.dispose();
      } finally {
        externalPi?.cleanup();
        proc = null;
        exited = undefined;
        externalPi = undefined;
      }
    }
  });

  realPiIt("leaves an independently owned enrolled Pi alive after fixture disposal", async () => {
    if (!pty) throw new Error("node-pty is required for the external-session regression");
    env = await Integration.create({ terminalSessions: true });
    externalPi = makePiEnv({ mockUrl: env.mock!.url, extensions: [fixtureExtensionPath()] });
    const { PIFI_CONTROL_SOCKET: _c, PIFI_BRIDGE_SOCKET: _b, ...base } = process.env;
    proc = pty.spawn(piBin(), [...externalPi.args, "-e", extension], {
      cols: 100,
      rows: 30,
      cwd: externalPi.cwd,
      env: {
        ...base,
        ...externalPi.env,
        PIFI_ENROLL_STATE_DIR: env.stateDir,
      } as Record<string, string>,
    });
    trackExit(proc);
    let output = "";
    proc.onData((data) => {
      output += data;
    });
    await waitFor(
      () => env.c.store.sessions.list().some((s) => s.external && s.runtime === "idle"),
      "external Pi enrolled",
      60_000,
    );
    const pid = proc.pid;
    await env.dispose();
    expect(() => process.kill(pid, 0)).not.toThrow();
    // The fixture command responds locally; the coordinator and mock model are gone.
    output = "";
    proc.write("/fixture-hello after-disposal\r");
    await waitFor(
      () => output.includes("fixture hello after-disposal"),
      "external Pi responds after fixture disposal",
    );
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  realPiIt(
    "automatically updates an enrolled connector only after its terminal draft is clear",
    async () => {
      if (!pty) throw new Error("node-pty is required for the external-session regression");
      env = await Integration.create({ terminalSessions: true });
      const bridgeDir = join(env.stateDir, "stale-fixture-bridge");
      const entry = join(bridgeDir, "pifi-terminal.js");
      cpSync(dirname(extension), bridgeDir, { recursive: true });
      const current = readFileSync(entry, "utf8");
      writeFileSync(
        entry,
        `${current}\n// Different connector fingerprint in this fixture only.\n`,
      );
      const { PIFI_CONTROL_SOCKET: _c, PIFI_BRIDGE_SOCKET: _b, ...base } = process.env;
      proc = pty.spawn(piBin(), [...env.pi!.args, "-e", entry], {
        cols: 100,
        rows: 30,
        cwd: env.repo!.path,
        env: {
          ...base,
          ...env.pi!.env,
          PIFI_ENROLL_STATE_DIR: env.stateDir,
          XDG_CACHE_HOME: join(env.stateDir, "fixture-cache"),
        } as Record<string, string>,
      });
      trackExit(proc);
      const pid = proc.pid;
      const draft = "keep this unsent draft";
      const session = await waitForValue(
        () => env.c.store.sessions.list().find((s) => s.external && s.connectorUpdatePending),
        "stale enrolled connector scheduled without a client",
        60_000,
      );
      const managed = env.agent!.supervisor.managedSession(session.id)!;
      const original = await waitForValue(
        () => managed.bridgeFeatures ?? undefined,
        "stale connector identity",
      );
      const replacements = new Set<string>();
      managed.on("bridge_features", (hello) => {
        if (hello.runtimeId !== original.runtimeId) replacements.add(hello.runtimeId);
      });
      proc.write(draft);
      await waitForValue(async () => {
        try {
          if ((await managed.resources()).hasEditorDraft) return true;
        } catch {
          // Binding may still be settling after enrollment.
        }
        return undefined;
      }, "native editor holds the draft");
      writeFileSync(entry, current);
      // More than the quiet period and a complete scheduler interval: the draft, not just
      // recent typing, must keep the old native runtime live even with a new connector on disk.
      await sleep(7500);
      expect((await managed.resources()).hasEditorDraft).toBe(true);
      expect(managed.bridgeFeatures?.runtimeId).toBe(original.runtimeId);
      expect(env.c.store.sessions.require(session.id)).toMatchObject({
        connectorStale: true,
        connectorUpdatePending: true,
        terminal: false,
      });

      proc.write("\u0015"); // Pi's delete-to-line-start binding, typed by the pane owner.
      await env.waitSession(
        session.id,
        (s) =>
          s.connectorStale === false &&
          s.connectorUpdatePending !== true &&
          !!s.bridge &&
          s.bridge.runtimeId !== original.runtimeId,
        "connector updated and rebound in the same session",
      );
      expect(managed.bridgeFeatures?.nativeSessionId).toBe(original.nativeSessionId);
      expect(managed.bridgeFeatures?.pid).toBe(pid);
      expect(managed.connectorUpdate).toMatchObject({
        reportedFingerprint: managed.connectorUpdate.targetFingerprint,
      });
      expect(replacements.size).toBe(1);
      expect(env.mock!.requests).toHaveLength(0);
      expect(() => process.kill(pid, 0)).not.toThrow();
      proc.write("/quit\r");
      await env.waitSession(session.id, (s) => s.runtime === "stopped", "user quit after update");
    },
  );

  realPiIt(
    "waits for request approval in an enrolled Pi and leaves local tools and quit user-owned",
    async () => {
      if (!pty) throw new Error("node-pty is required for the external-session regression");
      const objective = "Enrolled approval task";
      const marker = "enrolled-local-tool.txt";
      env = await Integration.create({
        terminalSessions: true,
        script: [
          {
            when: () => true,
            reply: (req) => {
              if (req.lastRole === "user" && req.lastText.includes("ENROLLED_TASK"))
                return { toolCalls: [{ name: "pifi_create_task", arguments: { objective } }] };
              if (req.lastRole === "user" && req.lastText.includes("LOCAL_BASH"))
                return {
                  toolCalls: [{ name: "bash", arguments: { command: `printf local > ${marker}` } }],
                };
              return { text: "Tool result observed." };
            },
          },
        ],
      });
      await env.ok("POST", "/api/policies", {
        body: {
          scope: "server",
          scopeId: null,
          priority: -1000,
          enabled: true,
          phases: ["request"],
          name: "Approve enrolled request",
          expression: '{"verdict":"ASK","reason":"Approve enrolled task"}',
        },
      });
      const { PIFI_CONTROL_SOCKET: _c, PIFI_BRIDGE_SOCKET: _b, ...base } = process.env;
      proc = pty.spawn(piBin(), [...env.pi!.args, "-e", extension], {
        cols: 100,
        rows: 30,
        cwd: env.repo!.path,
        env: { ...base, ...env.pi!.env, PIFI_ENROLL_STATE_DIR: env.stateDir } as Record<
          string,
          string
        >,
      });
      trackExit(proc);
      await waitFor(
        () => env.c.store.sessions.list().some((s) => s.external && s.runtime === "idle"),
        "external Pi enrolled",
        60_000,
      );
      const session = env.c.store.sessions.list().find((s) => s.external)!;
      const prompting = env.ok("POST", `/api/sessions/${session.id}/prompt`, {
        as: env.devices!.terminal,
        body: { text: "ENROLLED_TASK", mode: "prompt" },
      });
      const approval = await env.pendingInteraction(session.id);
      // The real ASK already proves the host has pinned the workspace for this binding. A dry
      // run must return the same verdict without adding another interaction or releasing this one.
      const pendingBefore = env.c.store.interactions.list("session_id = ? AND state = 'pending'", [
        session.id,
      ]);
      expect(
        await env.ok("POST", "/api/policies/test", {
          as: env.devices!.terminal,
          body: {
            sessionId: session.id,
            phase: "request",
            tool: null,
            request: { method: "task.create", args: { objective } },
          },
        }),
      ).toMatchObject({ verdict: "ASK", reason: "Approve enrolled task" });
      expect(
        env.c.store.interactions.list("session_id = ? AND state = 'pending'", [session.id]),
      ).toEqual(pendingBefore);
      expect(env.c.store.tasks.list().filter((task) => task.objective === objective)).toHaveLength(
        0,
      );
      await env.ok("POST", `/api/interactions/${approval.id}/answer`, {
        as: env.devices!.terminal,
        body: { revision: approval.revision, response: { kind: "confirm", confirmed: true } },
      });
      await prompting;
      await waitFor(
        () => env.c.store.tasks.list().filter((task) => task.objective === objective).length === 1,
        "approved task created",
      );
      await env.waitSession(session.id, (s) => s.runtime === "idle", "task turn settled");
      expect(env.c.store.tasks.list().filter((task) => task.objective === objective)).toHaveLength(
        1,
      );
      await env.ok("POST", `/api/sessions/${session.id}/prompt`, {
        as: env.devices!.terminal,
        body: { text: "LOCAL_BASH", mode: "prompt" },
      });
      await waitFor(() => existsSync(join(env.repo!.path, marker)), "local bash executed");
      expect(readFileSync(join(env.repo!.path, marker), "utf8")).toBe("local");
      await env.waitSession(session.id, (s) => s.runtime === "idle", "local turn settled");
      await env.ok("POST", `/api/sessions/${session.id}/stop`, { as: env.devices!.terminal });
      expect(() => process.kill(proc!.pid, 0)).not.toThrow();
      proc.write("/quit\r");
      await env.waitSession(session.id, (s) => s.runtime === "stopped", "user quit");
    },
  );

  existingIt("enrols, joins its project's views, rewinds in place and stops on quit", async () => {
    env = await Integration.create({ terminalSessions: true });
    const { terminal } = env.devices!;
    const client = `herdr:daily@${hostname()}`;
    const view = await env.ok("POST", "/api/scopes", {
      as: terminal,
      body: { name: "work", projectIds: [env.project.id] },
    });

    const cwd = join(env.repo!.path, "src");
    mkdirSync(cwd, { recursive: true });
    const { PIFI_CONTROL_SOCKET: _c, PIFI_BRIDGE_SOCKET: _b, ...base } = process.env;
    proc = pty!.spawn(piBin(), [...env.pi!.args, "-e", extension], {
      cols: 100,
      rows: 30,
      cwd,
      env: {
        ...base,
        ...env.pi!.env,
        PIFI_ENROLL_STATE_DIR: env.stateDir,
        HERDR_ENV: "1",
        HERDR_SOCKET_PATH: "/h/sessions/daily/herdr.sock",
        HERDR_PANE_ID: "w1:p2",
      } as Record<string, string>,
    });

    trackExit(proc);

    const found = await waitFor(
      () =>
        env.c.store.sessions
          .list()
          .some((s) => s.external && s.runtime === "idle" && s.treeNavigation),
      "enrolled session with tree navigation",
      60_000,
    ).then(() => env.c.store.sessions.list().find((s) => s.external)!);
    const s: Session = env.c.store.sessions.require(found.id);
    expect(s.terminal).toBe(false);
    expect(s.projectId).toBe(env.project.id);
    expect(s.workspaceId).not.toBeNull();
    expect(s.external).toEqual({ client });
    expect(s.place).toEqual({ terminalId: client, pane: "w1:p2" });
    const workspaces = Object.fromEntries(env.c.store.workspaces.list().map((w) => [w.id, w]));
    expect(sessionInScope(env.c.store.scopes.require(view.id), s, workspaces)).toBe(true);

    await env.ok("POST", `/api/sessions/${s.id}/prompt`, {
      as: terminal,
      body: { text: `Say hi ${steps("done")}` },
    });
    await env.waitSession(
      s.id,
      (x) => x.runtime === "idle" && /PIFI: DONE/.test(x.lastAssistantText ?? ""),
      "reply",
    );

    const tree: { rows: TreeRow[] } = await env.ok("GET", `/api/sessions/${s.id}/tree`, {
      as: terminal,
    });
    const firstUser = tree.rows.find(
      (row) => row.role === "user" && row.text.startsWith("Say hi"),
    )!;
    expect(firstUser).toBeDefined();
    const before = env.c.store.sessions.require(s.id);
    const pid = proc.pid;
    await expect(
      env.ok("POST", `/api/sessions/${s.id}/navigate`, {
        as: terminal,
        body: { entryId: firstUser.entryId },
      }),
    ).resolves.toMatchObject({ prefill: firstUser.text, epoch: (before.transcriptEpoch ?? 0) + 1 });
    expect(env.c.store.sessions.require(s.id)).toMatchObject({
      terminal: false,
      external: { client },
      transcriptEpoch: (before.transcriptEpoch ?? 0) + 1,
      nativeHandle: before.nativeHandle,
    });
    const settles = env.hostSettles(s.id);
    await env.ok("POST", `/api/sessions/${s.id}/prompt`, {
      as: terminal,
      body: { text: `Try again ${steps("done")}` },
    });
    await waitFor(() => env.hostSettles(s.id) > settles, "rewound turn settled");
    await env.waitSession(
      s.id,
      (x) => x.runtime === "idle" && /PIFI: DONE/.test(x.lastAssistantText ?? ""),
      "rewound session replied",
    );
    expect(() => process.kill(pid, 0)).not.toThrow();

    // Stop never quits the user's Pi.
    await env.ok("POST", `/api/sessions/${s.id}/stop`, { as: terminal });
    expect(env.c.store.sessions.require(s.id).runtime).toBe("idle");

    // Pi's native navigation can recall the old prompt into its local editor. The pane's
    // owner clears that line before typing /quit; PiFi does not clear their editor for them.
    proc.write("\u0015/quit\r");
    await env.waitSession(s.id, (x) => x.runtime === "stopped", "stopped after /quit");
    // Where it ran stays known after it stops, so a mirror there opens no tab for it.
    expect(env.c.store.sessions.require(s.id)).toMatchObject({
      external: null,
      place: { terminalId: client, pane: "w1:p2" },
    });
  });
});
