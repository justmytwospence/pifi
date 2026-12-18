// @module-tag slow
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { piBin, skipRealPi } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import {
  type SpawnedHolder,
  spawnHolder,
  terminalSupport,
} from "../../../pi-runtime/dist/index.js";
import { Integration, waitFor } from "./harness.js";

const supported = !skipRealPi && terminalSupport().ok;

/** A Pi the user starts from a terminal with `pifi run` (here its holder alone). */
describe.skipIf(!supported)("a Pi started with pifi run", { timeout: 180_000 }, () => {
  let env: Integration | undefined;
  let holder: SpawnedHolder | undefined;

  afterEach(async () => {
    try {
      await env?.dispose();
    } finally {
      holder?.kill();
      env = undefined;
      holder = undefined;
    }
  });

  it("waits for request approval and leaves its local tools to it", async () => {
    const objective = "Launched approval task";
    const marker = "launched-local-tool.txt";
    env = await Integration.create({
      terminalSessions: true,
      script: [
        {
          when: () => true,
          reply: (req) => {
            if (req.lastRole === "user" && req.lastText.includes("LAUNCHED_TASK"))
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
    const e = env;
    await e.ok("POST", "/api/policies", {
      body: {
        scope: "server",
        scopeId: null,
        priority: -1000,
        enabled: true,
        phases: ["request"],
        name: "Approve launched request",
        expression: '{"verdict":"ASK","reason":"Approve launched task"}',
      },
    });
    holder = spawnHolder({
      piBin: piBin(),
      cwd: e.repo!.path,
      args: e.pi!.args,
      env: e.pi!.env,
      runtimeDir: join(e.stateDir, "runtime"),
      launch: "terminal",
    });
    await waitFor(
      () => e.c.store.sessions.list().some((s) => s.launch === "terminal" && s.runtime === "idle"),
      "launched Pi adopted",
      60_000,
    );
    const session = e.c.store.sessions.list().find((s) => s.launch === "terminal")!;
    expect(session).toMatchObject({ terminal: true, projectId: e.project.id });
    expect(session.bridge?.policyState).not.toBe("active");
    const prompting = e.ok("POST", `/api/sessions/${session.id}/prompt`, {
      as: e.devices!.terminal,
      body: { text: "LAUNCHED_TASK", mode: "prompt" },
    });
    const approval = await e.pendingInteraction(session.id);
    // The real ASK already proves the host has pinned the workspace for this binding. A dry
    // run must return the same verdict without adding another interaction or releasing this one.
    const pendingBefore = e.c.store.interactions.list("session_id = ? AND state = 'pending'", [
      session.id,
    ]);
    expect(
      await e.ok("POST", "/api/policies/test", {
        as: e.devices!.terminal,
        body: {
          sessionId: session.id,
          phase: "request",
          tool: null,
          request: { method: "task.create", args: { objective } },
        },
      }),
    ).toMatchObject({ verdict: "ASK", reason: "Approve launched task" });
    expect(
      e.c.store.interactions.list("session_id = ? AND state = 'pending'", [session.id]),
    ).toEqual(pendingBefore);
    expect(e.c.store.tasks.list().filter((task) => task.objective === objective)).toHaveLength(0);
    await e.ok("POST", `/api/interactions/${approval.id}/answer`, {
      as: e.devices!.terminal,
      body: { revision: approval.revision, response: { kind: "confirm", confirmed: true } },
    });
    await prompting;
    await waitFor(
      () => e.c.store.tasks.list().filter((task) => task.objective === objective).length === 1,
      "approved task created",
    );
    await e.waitSession(session.id, (s) => s.runtime === "idle", "task turn settled");
    // Local tool permissions: no policy hook stands between it and its shell.
    await e.ok("POST", `/api/sessions/${session.id}/prompt`, {
      as: e.devices!.terminal,
      body: { text: "LOCAL_BASH", mode: "prompt" },
    });
    await waitFor(() => existsSync(join(e.repo!.path, marker)), "local bash executed");
    expect(readFileSync(join(e.repo!.path, marker), "utf8")).toBe("local");
    await e.waitSession(session.id, (s) => s.runtime === "idle", "local turn settled");
    // Stop ends the turn, not the Pi its terminal shows.
    await e.ok("POST", `/api/sessions/${session.id}/stop`, { as: e.devices!.terminal });
    expect(() => process.kill(holder!.pid!, 0)).not.toThrow();
  });
});
