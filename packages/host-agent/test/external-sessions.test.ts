// biome-ignore-all lint/complexity/useLiteralKeys: Exercise private supervisor state without starting Pi.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnrollMeta } from "@pifi/pi-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterCatalog } from "../src/adapters.js";
import { HostDb } from "../src/db/index.js";
import { ExternalSessionWatcher, launchedHolders } from "../src/external-sessions.js";
import type { CoordinatorLink } from "../src/link.js";
import { silentLogger } from "../src/logger.js";
import { type HostSessionRecord, SessionSupervisor } from "../src/supervisor.js";
import { mockProfile } from "./helpers.js";

let dir: string;
/** Sockets something listens on (the watcher's probe is replaced). */
let live: Set<string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sy-ext-w-"));
  mkdirSync(join(dir, "runtime"));
  live = new Set();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An enrolment socket; `listen` makes it a live one, else nothing listens on it. */
async function enrol(name: string, meta: Partial<EnrollMeta> | null, listen = true) {
  const sock = join(dir, "runtime", name);
  writeFileSync(sock, "");
  if (listen) live.add(sock);
  if (meta)
    writeFileSync(
      `${sock}.json`,
      JSON.stringify({
        pid: process.pid,
        cwd: "/repo",
        client: "herdr:default@mac",
        sessionId: "s1",
        sessionFile: "/s1.jsonl",
        startedAt: "2026-01-01T00:00:00.000Z",
        ...meta,
      }),
    );
  return sock;
}

/** The launch marker `pifi run` writes beside its holder's socket (`pid` defaults to this one). */
function holder(sock: string, pid = process.pid) {
  writeFileSync(`${sock}.launch`, String(pid));
}

function watcher(inUse = new Set<string>(), switched = new Set<string>()) {
  const supervisor = {
    usesSocket: vi.fn((p: string) => inUse.has(p)),
    switchedHolder: vi.fn((p: string) => switched.has(p)),
    adoptExternal: vi.fn(async (p: string) => {
      inUse.add(p);
      return "adopted" as const;
    }),
    adoptLaunched: vi.fn(async (p: string) => {
      inUse.add(p);
      return "adopted" as const;
    }),
  };
  const w = new ExternalSessionWatcher({
    supervisor,
    runtimeDir: join(dir, "runtime"),
    log: silentLogger(),
    listening: async (p) => live.has(p),
  });
  return { w, supervisor };
}

describe("ExternalSessionWatcher", () => {
  it("adopts an enrolled Pi once", async () => {
    const sock = await enrol("ext-0000abcd.sock", {});
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(supervisor.adoptExternal).toHaveBeenCalledExactlyOnceWith(
      sock,
      expect.objectContaining({ pid: process.pid, sessionFile: "/s1.jsonl" }),
    );
  });

  it("ignores other files", async () => {
    await enrol("ext-nothex!.sock", {});
    await enrol("term-nothex!.sock", {});
    await enrol("bridge-0000abcd.sock", {});
    const { w, supervisor } = watcher();
    await w.scan();
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
    expect(supervisor.adoptLaunched).not.toHaveBeenCalled();
  });

  it("adopts a launched holder with a meta file", async () => {
    const sock = await enrol("term-0000abcd.sock", { client: null });
    holder(sock);
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(supervisor.adoptLaunched).toHaveBeenCalledExactlyOnceWith(
      sock,
      expect.objectContaining({ pid: process.pid, sessionFile: "/s1.jsonl" }),
    );
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });

  it("leaves a holder without a meta file alone", async () => {
    const bare = await enrol("term-0000beef.sock", null, false);
    const old = new Date(Date.now() - 120_000);
    utimesSync(bare, old, old);
    const dead = await enrol("term-0000dead.sock", { pid: 2 ** 22 + 12345 }, false);
    const { w, supervisor } = watcher();
    await w.scan();
    expect(supervisor.adoptLaunched).not.toHaveBeenCalled();
    // The holder owns its socket and the startup sweep the rest: nothing is removed here.
    expect(existsSync(bare)).toBe(true);
    expect(existsSync(dead)).toBe(true);
    expect(existsSync(`${dead}.json`)).toBe(true);
  });

  it("needs a listening socket and a live holder", async () => {
    const noMarker = await enrol("term-0000a001.sock", {});
    const deadHolder = await enrol("term-0000a002.sock", {});
    holder(deadHolder, 2 ** 22 + 12345);
    const deaf = await enrol("term-0000a003.sock", {}, false);
    holder(deaf);
    const redirected = await enrol("term-0000a004.sock", {});
    holder(redirected);
    writeFileSync(`${redirected}.redirect`, JSON.stringify({ sessionId: "ses_1", reason: "live" }));
    const ok = await enrol("term-0000a005.sock", {});
    holder(ok);
    const { w, supervisor } = watcher();
    await w.scan();
    expect(supervisor.adoptLaunched).toHaveBeenCalledExactlyOnceWith(ok, expect.anything());
    expect(existsSync(noMarker) && existsSync(deadHolder) && existsSync(deaf)).toBe(true);
  });

  it("adopts a held Pi that switched sessions without a launch marker", async () => {
    // PiFi started this holder (no launch marker); its Pi wrote the meta after a `/new`.
    const switchedSock = await enrol("term-0000b001.sock", {});
    const other = await enrol("term-0000b002.sock", {});
    const { w, supervisor } = watcher(new Set(), new Set([switchedSock]));
    await w.scan();
    expect(supervisor.adoptLaunched).toHaveBeenCalledExactlyOnceWith(
      switchedSock,
      expect.anything(),
    );
    expect(existsSync(other)).toBe(true);
  });

  it("offers a Pi it could not adopt again only later or with a new session", async () => {
    const sock = await enrol("term-0000c0de.sock", {});
    holder(sock);
    const { w, supervisor } = watcher();
    supervisor.adoptLaunched.mockResolvedValue("skipped" as never);
    const t = Date.now();
    await w.scan(t);
    await w.scan(t + 1000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(1);
    await w.scan(t + 31_000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(2);
    // A `/new` in that Pi rewrites the meta: offered at once.
    writeFileSync(
      `${sock}.json`,
      JSON.stringify({
        pid: process.pid,
        cwd: "/repo",
        client: null,
        sessionId: "s2",
        sessionFile: "/s2.jsonl",
        startedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    await w.scan(t + 32_000);
    expect(supervisor.adoptLaunched).toHaveBeenCalledTimes(3);
  });

  it("removes the socket of a Pi that is gone, and stale sockets without meta", async () => {
    const dead = await enrol("ext-0000dead.sock", { pid: 2 ** 22 + 12345 });
    const bare = await enrol("ext-0000beef.sock", null, false);
    const fresh = await enrol("ext-0000f00d.sock", null, false);
    const old = new Date(Date.now() - 120_000);
    utimesSync(bare, old, old);
    const { w, supervisor } = watcher();
    await w.scan();
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(`${dead}.json`)).toBe(false);
    expect(existsSync(bare)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });

  it("removes a socket nothing listens on, even while its Pi still runs", async () => {
    // A socket left behind: its Pi still runs, but nothing listens on it.
    const stale = await enrol("ext-0000c0de.sock", {}, false);
    const { w, supervisor } = watcher();
    await w.scan();
    await w.scan();
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(`${stale}.json`)).toBe(false);
    expect(supervisor.adoptExternal).not.toHaveBeenCalled();
  });
});

describe("launchedHolders", () => {
  it("keeps holders whose Pi or, before the meta, holder still runs", async () => {
    const withMeta = await enrol("term-0000abcd.sock", {});
    await enrol("term-0000dead.sock", { pid: 2 ** 22 + 12345 });
    const early = await enrol("term-0000beef.sock", null);
    writeFileSync(`${early}.launch`, String(process.pid));
    const gone = await enrol("term-0000f00d.sock", null);
    writeFileSync(`${gone}.launch`, String(2 ** 22 + 12345));
    await enrol("term-0000c0de.sock", null);
    expect(launchedHolders([join(dir, "runtime")]).sort()).toEqual([early, withMeta].sort());
  });
});

describe("adopting a launched holder", () => {
  const closers: (() => void)[] = [];
  afterEach(() => {
    for (const close of closers.splice(0)) close();
  });

  function supervisor() {
    const db = new HostDb(":memory:");
    db.migrate();
    closers.push(() => db.close());
    return new SessionSupervisor({
      db,
      link: { emit: vi.fn() } as unknown as CoordinatorLink,
      hostId: "host",
      catalog: {} as AdapterCatalog,
      log: silentLogger(),
      pi: () => ({ compatible: true, reason: null }),
    });
  }

  function record(over: Partial<HostSessionRecord> = {}): HostSessionRecord {
    const now = new Date().toISOString();
    return {
      id: "ses_held",
      title: "Held",
      subtitle: null,
      cwd: "/repo",
      workspaceRoot: "/repo",
      projectId: null,
      workspaceId: null,
      runId: null,
      taskId: null,
      dispatchKey: null,
      profile: mockProfile,
      nativeHandle: { sessionId: "s1", sessionFile: "/s1.jsonl" },
      runtime: "idle",
      runtimeDetail: null,
      controlRevision: 1,
      controlMode: "human",
      origin: "human",
      readOnly: false,
      provenance: "created",
      nextOrder: 0,
      queue: { steering: [], followUp: [] },
      stats: null,
      lastAssistantText: null,
      lastActivityAt: now,
      createdAt: now,
      ...over,
    };
  }

  const meta: EnrollMeta = {
    pid: process.pid,
    cwd: "/repo",
    client: null,
    sessionId: "s1",
    sessionFile: "/s1.jsonl",
    startedAt: "2026-01-01T00:00:00.000Z",
  };
  const redirect = (sock: string) => JSON.parse(readFileSync(`${sock}.redirect`, "utf8"));

  it("a launched Pi on a live session is redirected, not adopted", async () => {
    const sup = supervisor();
    const rec = record();
    sup["records"].set(rec.id, rec);
    sup["live"].set(rec.id, sup["newLive"](rec));
    const sock = join(dir, "runtime", "term-0000abcd.sock");
    expect(await sup.adoptLaunched(sock, meta)).toBe("skipped");
    expect(redirect(sock)).toEqual({ sessionId: "ses_held", reason: "live" });
    expect(statSync(`${sock}.redirect`).mode & 0o777).toBe(0o600);
    expect([...sup["records"].keys()]).toEqual(["ses_held"]);
    expect(rec.launch).toBeUndefined();
  });

  it("a Pi PiFi started that switched to a live session is not redirected", async () => {
    const sup = supervisor();
    const rec = record();
    sup["records"].set(rec.id, rec);
    sup["live"].set(rec.id, sup["newLive"](rec));
    const sock = join(dir, "runtime", "term-0000abce.sock");
    sup["switched"].set(sock, {
      launch: null,
      profile: mockProfile,
      projectId: null,
      workspaceId: null,
      workspaceRoot: "/repo",
      controlMode: "human",
      origin: "human",
      policyRequired: true,
      provenance: "created",
      spec: null,
    });
    // Nothing reads a redirect there: it is offered again later instead.
    expect(await sup.adoptLaunched(sock, meta)).toBe("skipped");
    expect(existsSync(`${sock}.redirect`)).toBe(false);
    expect(sup.switchedHolder(sock)).toBe(true);
  });

  it("a task's session is redirected as managed", async () => {
    for (const [i, over] of [
      { taskId: "tsk_1" },
      { runId: "run_1" },
      { policyRequired: true },
      { controlMode: "automation" as const },
    ].entries()) {
      const sup = supervisor();
      const rec = record({ runtime: "stopped", ...over });
      sup["records"].set(rec.id, rec);
      const sock = join(dir, "runtime", `term-0000000${i}.sock`);
      expect(await sup.adoptLaunched(sock, meta)).toBe("skipped");
      expect(redirect(sock)).toEqual({ sessionId: "ses_held", reason: "managed" });
      expect(sup["records"].get(rec.id)).toEqual(rec);
    }
  });
});
