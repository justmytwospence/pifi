import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client, Scope } from "@pifi/protocol";
import { ApiClient } from "@pifi/terminal";
import { describe, expect, it, vi } from "vitest";
import { type OpenOnceRequest, startOpenService } from "../src/clients/open.js";
import { writeClientConfig } from "../src/config.js";
import { pickerBinding, recordedBinding, seedBinding, syncClient } from "../src/mirror/binding.js";
import { daemonEnv, writePairFile } from "../src/mirror/pair.js";
import { stubFetch, testCtx } from "./helpers.js";

const at = "2026-01-01T00:00:00.000Z";
const scope = (id: string, name: string): Scope => ({
  id,
  name,
  mode: "all",
  projectIds: null,
  hostIds: null,
  sessionIds: [],
  source: null,
  createdAt: at,
  updatedAt: at,
});
const WORK = scope("viw_work", "work");
const PERSONAL = scope("viw_personal", "personal");
const ID = "herdr:personal@mac";
const client = (over: Partial<Client> = {}): Client => ({
  id: ID,
  kind: "herdr",
  name: "personal",
  machine: "mac",
  deviceId: "dev_1",
  hostId: null,
  mirror: "none",
  scopeId: null,
  bindingSetAt: at,
  shows: [],
  lastSeenAt: at,
  createdAt: at,
  ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("recordedBinding", () => {
  const scopes = [WORK, PERSONAL];
  it("reads the recorded binding, never the name", () => {
    expect(recordedBinding({ scopes, clients: [] }, ID)).toBe("off");
    expect(recordedBinding({ scopes, clients: [client()] }, ID)).toBe("off");
    expect(recordedBinding({ scopes, clients: [client({ mirror: "all" })] }, ID)).toBeNull();
    expect(
      recordedBinding({ scopes, clients: [client({ mirror: "scope", scopeId: WORK.id })] }, ID),
    ).toBe(WORK);
    expect(
      recordedBinding({ scopes, clients: [client({ mirror: "scope", scopeId: "viw_gone" })] }, ID),
    ).toBe("off");
  });
});

describe("seedBinding", () => {
  const st = { scopes: [WORK, PERSONAL] };
  it("takes PIFI_VIEW, by name or id", () => {
    expect(seedBinding({ PIFI_VIEW: "work" }, "personal", st, false)).toEqual({
      mirror: "scope",
      scopeId: WORK.id,
    });
    expect(seedBinding({ PIFI_VIEW: WORK.id }, "x", st, true)).toEqual({
      mirror: "scope",
      scopeId: WORK.id,
    });
  });

  it("waits while PIFI_VIEW names no scope", () => {
    expect(seedBinding({ PIFI_VIEW: "later" }, "personal", st, true)).toBeUndefined();
  });

  it("takes the scope named after the session only if it was mirroring", () => {
    expect(seedBinding({}, "personal", st, true)).toEqual({
      mirror: "scope",
      scopeId: PERSONAL.id,
    });
    expect(seedBinding({}, "personal", st, false)).toEqual({ mirror: "none" });
    expect(seedBinding({}, "default", st, true)).toEqual({ mirror: "none" });
  });
});

describe("pickerBinding", () => {
  it("uses the recorded binding when there is one, else PIFI_VIEW, never the name", () => {
    const scopes = [WORK, PERSONAL];
    expect(pickerBinding({ scopes, clients: [client({ mirror: "all" })] }, {}, ID)).toBeNull();
    expect(pickerBinding({ scopes, clients: [] }, { PIFI_VIEW: "work" }, ID)).toBe(WORK);
    expect(pickerBinding({ scopes, clients: [] }, {}, ID)).toBe("off");
  });
});

describe("syncClient", () => {
  const info = { id: ID, kind: "herdr" as const, name: "personal", machine: "mac", hostId: null };
  const path = "PUT /api/clients/herdr%3Apersonal%40mac";

  it("reports with a seed until a binding is recorded, then without", async () => {
    let st: { scopes: Scope[]; clients: Client[] } = { scopes: [WORK], clients: [] };
    const listeners: (() => void)[] = [];
    const { fetch, calls } = stubFetch({
      [path]: (c) => client({ mirror: (c.body as any).seed?.mirror, scopeId: WORK.id }),
    });
    const api = new ApiClient({ coordinatorUrl: "http://coord", credential: "c", fetch });
    const sync = syncClient({
      api,
      info,
      state: () => st,
      subscribe: (fn) => {
        listeners.push(fn);
        return () => {};
      },
      env: { PIFI_VIEW: "work" },
      wasMirroring: false,
      shows: () => ["ses_1"],
      log: () => {},
    });
    await tick();
    expect(calls[0]!.body).toEqual({
      kind: "herdr",
      name: "personal",
      machine: "mac",
      hostId: null,
      shows: ["ses_1"],
      seed: { mirror: "scope", scopeId: WORK.id },
    });
    expect(sync.binding()).toBe("off");
    st = { scopes: [WORK], clients: [client({ mirror: "scope", scopeId: WORK.id })] };
    for (const l of listeners) l();
    expect(sync.binding()).toBe(WORK);
    sync.report();
    await tick();
    expect(calls).toHaveLength(1); // shows unchanged
    await sync.stop();
  });

  it("an older coordinator logs once and mirrors nothing", async () => {
    // No /api/clients route: the stub answers 404 "No route ...", as the coordinator does.
    const { fetch, calls } = stubFetch({});
    const api = new ApiClient({ coordinatorUrl: "http://coord", credential: "c", fetch });
    const lines: string[] = [];
    const listeners: (() => void)[] = [];
    const sync = syncClient({
      api,
      info,
      state: () => ({ scopes: [PERSONAL], clients: [] }),
      subscribe: (fn) => {
        listeners.push(fn);
        return () => {};
      },
      env: { PIFI_VIEW: "personal" },
      wasMirroring: true,
      log: (l) => lines.push(l),
    });
    await tick();
    expect(sync.binding()).toBe("off");
    expect(lines).toEqual([
      "this coordinator is older than this CLI (it has no clients): upgrade the coordinator",
    ]);
    for (const l of listeners) l();
    sync.report();
    await tick();
    expect(calls).toHaveLength(1);
    expect(lines).toHaveLength(1);
    await sync.stop();
  });
});

describe("writePairFile", () => {
  it("writes a pair env file for any valid ClientKind", () => {
    const dir = mkdtempSync(join(tmpdir(), "sy-pair-"));
    try {
      const ctx = { env: { XDG_CONFIG_HOME: dir }, out: () => {}, err: () => {} } as any;
      const path = writePairFile(ctx, "zellij", "work", { cli: "/usr/local/bin/pifi" });
      expect(path).toBe(join(dir, "pifi-zellij", "work.env"));
      expect(readFileSync(path, "utf8")).toBe('PIFI_CLI="/usr/local/bin/pifi"\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("syncClient onReported", () => {
  const info = { id: ID, kind: "herdr" as const, name: "personal", machine: "mac", hostId: null };

  it("is called after each successful report only", async () => {
    let fail = true;
    const { fetch } = stubFetch({
      "PUT /api/clients/herdr%3Apersonal%40mac": () => {
        if (fail) return { status: 503, body: { error: { code: "internal", message: "down" } } };
        return client();
      },
    });
    const api = new ApiClient({ coordinatorUrl: "http://coord", credential: "c", fetch });
    const reported = vi.fn();
    const shows = { value: ["ses_1"] };
    const sync = syncClient({
      api,
      info,
      state: () => ({ scopes: [], clients: [client()] }),
      subscribe: () => () => {},
      env: {},
      wasMirroring: false,
      shows: () => shows.value,
      onReported: reported,
      log: () => {},
    });
    await tick();
    expect(reported).not.toHaveBeenCalled();
    fail = false;
    shows.value = ["ses_2"];
    sync.report();
    await tick();
    expect(reported).toHaveBeenCalledOnce();
    expect(reported.mock.calls[0]![0]).toMatchObject({ id: ID });
    await sync.stop();
  });
});

describe("Open once registration", () => {
  const CID = "herdr:default@mac";
  function channel(level: number | null = 26) {
    const sent: any[] = [];
    const listeners = { request: new Set<any>(), live: new Set<any>(), down: new Set<any>() };
    const ch = {
      level,
      apiLevel: () => ch.level,
      send: (f: any) => {
        sent.push(f);
        return true;
      },
      onOpenRequest: (fn: any) => {
        listeners.request.add(fn);
        return () => listeners.request.delete(fn);
      },
      onLive: (fn: any) => {
        listeners.live.add(fn);
        return () => listeners.live.delete(fn);
      },
      onDisconnect: (fn: any) => {
        listeners.down.add(fn);
        return () => listeners.down.delete(fn);
      },
      request: (r: Partial<OpenOnceRequest> = {}) => {
        for (const fn of listeners.request)
          fn({
            phase: "preview",
            requestId: "req_1",
            clientId: CID,
            sessionIds: ["ses_1"],
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            ...r,
          });
      },
      live: () => {
        for (const fn of listeners.live) fn();
      },
      down: () => {
        for (const fn of listeners.down) fn();
      },
      listeners,
    };
    return { ch, sent };
  }
  const registers = (sent: any[]) => sent.filter((f) => f.type === "client.open.register");
  const results = (sent: any[]) => sent.filter((f) => f.type === "client.open.result");

  it("registers only after a successful report, and again on each live connection", () => {
    const { ch, sent } = channel();
    const svc = startOpenService({
      channel: ch,
      clientId: CID,
      layout: "A space per checkout, a tab per session",
      handle: vi.fn(),
      log: () => {},
    });
    expect(sent).toEqual([]);
    ch.live();
    expect(sent).toEqual([]);
    svc.reported();
    svc.reported();
    expect(registers(sent)).toEqual([
      {
        type: "client.open.register",
        clientId: CID,
        version: 1,
        layout: "A space per checkout, a tab per session",
      },
    ]);
    ch.down();
    ch.live();
    expect(registers(sent)).toHaveLength(2);
    svc.stop();
    expect(ch.listeners.request.size + ch.listeners.live.size + ch.listeners.down.size).toBe(0);
  });

  it("does not register with a coordinator that does not route it", () => {
    const old = channel(25);
    const lines: string[] = [];
    const a = startOpenService({
      channel: old.ch,
      clientId: CID,
      layout: "A tab per session",
      handle: vi.fn(),
      log: (l) => lines.push(l),
    });
    a.reported();
    a.reported();
    expect(old.sent).toEqual([]);
    expect(lines).toEqual(["this coordinator does not offer Open once yet"]);
    // Not yet known (between connections): wait for the next live connection.
    const unknown = channel(null);
    const b = startOpenService({
      channel: unknown.ch,
      clientId: CID,
      layout: "A tab per session",
      handle: vi.fn(),
      log: () => {},
    });
    b.reported();
    expect(unknown.sent).toEqual([]);
    unknown.ch.level = 26;
    unknown.ch.live();
    expect(registers(unknown.sent)).toHaveLength(1);
  });

  it("answers addressed requests once per id, and drops misdirected, expired and unregistered ones", async () => {
    const { ch, sent } = channel();
    const handle = vi.fn(async (_phase: string, ids: string[]) =>
      ids.map((sessionId) => ({ sessionId, status: "open" as const })),
    );
    const svc = startOpenService({
      channel: ch,
      clientId: CID,
      layout: "L",
      handle,
      log: () => {},
    });
    ch.request(); // before registering
    svc.reported();
    ch.request({ clientId: "herdr:other@mac" });
    ch.request({ expiresAt: new Date(Date.now() - 1).toISOString() });
    ch.request({ expiresAt: "garbage" });
    await tick();
    expect(handle).not.toHaveBeenCalled();
    ch.request({ phase: "open", requestId: "req_2", sessionIds: ["ses_1", "ses_1", "ses_2"] });
    ch.request({ phase: "open", requestId: "req_2" }); // still running: nothing more
    await tick();
    ch.request({ phase: "open", requestId: "req_2" }); // done: its result again, no new open
    await tick();
    expect(handle).toHaveBeenCalledOnce();
    expect(handle.mock.calls[0]![1]).toEqual(["ses_1", "ses_2"]);
    const rows = [
      { sessionId: "ses_1", status: "open" },
      { sessionId: "ses_2", status: "open" },
    ];
    expect(results(sent)).toEqual([
      { type: "client.open.result", requestId: "req_2", clientId: CID, phase: "open", rows },
      { type: "client.open.result", requestId: "req_2", clientId: CID, phase: "open", rows },
    ]);
    svc.stop();
  });

  it("aborts work in hand on disconnect and does not answer it", async () => {
    const { ch, sent } = channel();
    let signal: AbortSignal | null = null;
    let finish: () => void = () => {};
    const handle = vi.fn(
      (_phase: string, ids: string[], s: AbortSignal) =>
        new Promise<any[]>((resolve) => {
          signal = s;
          finish = () => resolve(ids.map((sessionId) => ({ sessionId, status: "failed" })));
        }),
    );
    const svc = startOpenService({
      channel: ch,
      clientId: CID,
      layout: "L",
      handle,
      log: () => {},
    });
    svc.reported();
    ch.request({ phase: "open" });
    await tick();
    ch.down();
    expect(signal!.aborted).toBe(true);
    expect(signal!.reason).toBe("disconnected");
    finish();
    await tick();
    expect(results(sent)).toEqual([]);
    svc.stop();
  });
});

describe("daemonEnv", () => {
  it("adds the resolved connection and launcher to the caller's environment", () => {
    const ctx = testCtx(stubFetch({}).fetch, { PATH: "/bin" });
    expect(
      daemonEnv(ctx, { coordinator: "https://sy", credential: "cred" }, "/s/l", "herdr"),
    ).toMatchObject({
      PATH: "/bin",
      PIFI_URL: "https://sy",
      PIFI_TOKEN: "cred",
      PIFI_LAUNCHER: "/s/l",
      PIFI_HERDR_LAUNCHER: "/s/l",
    });
    const tmux = daemonEnv(ctx, { coordinator: "https://sy", credential: "cred" }, "/t/l", "tmux");
    expect(tmux).toMatchObject({ PIFI_LAUNCHER: "/t/l", PIFI_TMUX_LAUNCHER: "/t/l" });
    expect(tmux).not.toHaveProperty("PIFI_HERDR_LAUNCHER");
  });

  it("falls back to client.json and never reads process.env", () => {
    const ctx = testCtx(stubFetch({}).fetch, {});
    writeClientConfig(ctx.paths!.clientConfig!, {
      coordinatorUrl: "https://c",
      credential: "devcred",
    });
    const env = daemonEnv(ctx, {}, null, "herdr");
    expect(env).toMatchObject({ PIFI_URL: "https://c", PIFI_TOKEN: "devcred" });
    // The test context's HOME, not this process's.
    expect(env.HOME).toBe(ctx.env.HOME);
    expect(env.HOME).not.toBe(process.env.HOME);
    expect(env).not.toHaveProperty("PIFI_LAUNCHER");
  });

  it("throws when not signed in", () => {
    const ctx = testCtx(stubFetch({}).fetch, {});
    expect(() => daemonEnv(ctx, {}, "/s/l", "herdr")).toThrow(/Not signed in/);
  });
});
