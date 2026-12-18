import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pifiTerminal from "../src/bridge/pifi-terminal.js";
import { PiTerminalProcess } from "../src/terminal-process.js";

let dir: string;
let runtime: string;
const saved = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY };

async function until(pred: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function fakePi() {
  const handlers = new Map<string, ((e: any, c: any) => void)[]>();
  return {
    on: vi.fn((name: string, fn: (e: any, c: any) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    }),
    emit(name: string, event: any, ctx: any) {
      for (const fn of handlers.get(name) ?? []) fn({ type: name, ...event }, ctx);
    },
    events: { on: vi.fn() },
    sendUserMessage: vi.fn(),
    appendEntry: vi.fn(),
    registerTool: vi.fn(),
    registerCommand: vi.fn(),
    getSessionName: () => null,
    getThinkingLevel: () => "off",
  };
}

function fakeCtx() {
  return {
    cwd: "/tmp/project",
    ui: {
      select: vi.fn(),
      confirm: vi.fn(),
      input: vi.fn(),
      editor: vi.fn(),
      notify: vi.fn(),
      getEditorText: () => "",
    },
    isIdle: () => true,
    hasPendingMessages: () => false,
    abort: vi.fn(),
    shutdown: vi.fn(),
    model: null,
    sessionManager: {
      getSessionId: () => "nat-1",
      getSessionFile: () => "/tmp/nat-1.jsonl",
      getEntries: () => [],
      getLeafId: () => null,
    },
  };
}

function control(path: string) {
  const lines: any[] = [];
  const s: Socket = createConnection(path);
  let buf = "";
  s.setEncoding("utf8");
  s.on("data", (chunk: string) => {
    buf += chunk;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      lines.push(JSON.parse(buf.slice(0, nl)));
      buf = buf.slice(nl + 1);
    }
  });
  s.write(`${JSON.stringify({ role: "control" })}\n`);
  return { lines, s, send: (o: object) => s.write(`${JSON.stringify(o)}\n`) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sy-enr-"));
  runtime = join(dir, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
  process.env.PIFI_ENROLL_STATE_DIR = dir;
  process.env.HERDR_ENV = "1";
  process.env.HERDR_SOCKET_PATH = "/h/sessions/daily/herdr.sock";
  delete process.env.PIFI_CONTROL_SOCKET;
  delete process.env.PIFI_LAUNCH;
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
});

afterEach(() => {
  for (const k of ["PIFI_ENROLL_STATE_DIR", "HERDR_ENV", "HERDR_SOCKET_PATH"])
    delete process.env[k];
  Object.defineProperty(process.stdin, "isTTY", { value: saved.stdin, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: saved.stdout, configurable: true });
  rmSync(dir, { recursive: true, force: true });
});

const sockets = () => readdirSync(runtime).filter((f) => /^ext-[0-9a-f]{8}\.sock$/.test(f));

describe("enrolled terminal extension", () => {
  it("updates terminal navigation capability on each hello and clears it on detach", async () => {
    const pi = fakePi();
    const ctx = fakeCtx();
    Object.assign(ctx.sessionManager, { getEntry: () => undefined });
    pifiTerminal(pi);
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const proc = await PiTerminalProcess.attach(join(runtime, sockets()[0]!));
    await until(() => proc.treeNavigation);
    const events: boolean[] = [];
    proc.on("capabilities", (c) => events.push(c.treeNavigation));
    Object.assign(ctx.sessionManager, { getEntry: undefined });
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => events.length === 1);
    expect(events).toEqual([false]);
    expect(proc.treeNavigation).toBe(false);
    Object.assign(ctx.sessionManager, { getEntry: () => undefined });
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => proc.treeNavigation);
    proc.detach();
    expect(proc.treeNavigation).toBe(false);
    expect(events).toEqual([false, true, false]);
    pi.emit("session_shutdown", { reason: "quit" }, ctx);
  });
  it("advertises and safely guards enrolled tree navigation at receipt and execution", async () => {
    const pi = fakePi();
    const ctx = fakeCtx();
    const entry = { id: "e1", type: "message", message: { role: "user", content: "hello" } };
    Object.assign(ctx.sessionManager, {
      getEntry: (id: string) => (id === "e1" ? entry : undefined),
      getBranch: () => [entry],
    });
    let draft: unknown = "";
    ctx.ui.getEditorText = () => draft as string;
    pifiTerminal(pi);
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const c = control(join(runtime, sockets()[0]!));
    await until(() => c.lines.some((l) => l.type === "extension_hello"));
    expect(c.lines.find((l) => l.type === "extension_hello").treeNavigation).toBe(true);
    const handler = pi.registerCommand.mock.calls.find(([name]) => name === "pifi-internal")![1]
      .handler;
    const nav = { type: "navigate_tree", entryId: "e1", sessionFile: "/tmp/nat-1.jsonl" };
    const send = (id: string, extra = {}) => c.send({ ...nav, ...extra, id });
    const response = async (id: string) => {
      await until(() => c.lines.some((l) => l.type === "response" && l.id === id));
      return c.lines.find((l) => l.type === "response" && l.id === id);
    };
    const run = async (index: number, commandCtx: any) => {
      await until(() => pi.sendUserMessage.mock.calls.length > index);
      const token = String(pi.sendUserMessage.mock.calls[index]![0]).split(" ")[1];
      await handler(token, commandCtx);
    };
    const navigateTree = vi.fn(async () => ({ cancelled: false }));
    send("ok");
    await run(0, { ...ctx, navigateTree });
    expect((await response("ok")).data).toEqual({
      leafId: null,
      editorText: "hello",
      entries: [entry],
    });
    expect(navigateTree).toHaveBeenCalledOnce();
    draft = "local draft";
    send("draft");
    expect((await response("draft")).error).toBe(
      "Send or clear the draft in your terminal before rewinding.",
    );
    expect(draft).toBe("local draft");
    draft = "";
    send("late");
    await until(() => pi.sendUserMessage.mock.calls.length === 2);
    draft = "new draft";
    await run(1, { ...ctx, navigateTree });
    expect((await response("late")).error).toBe(
      "Send or clear the draft in your terminal before rewinding.",
    );
    draft = null;
    send("missing");
    expect((await response("missing")).error).toBe("Rewind isn’t available in this Pi.");
    draft = "";
    send("stale", { sessionFile: "/other" });
    expect((await response("stale")).error).toBe("The session changed; reload and try again");
    send("missing-late");
    await run(2, { ...ctx, ui: { ...ctx.ui, getEditorText: () => undefined }, navigateTree });
    expect((await response("missing-late")).error).toBe("Rewind isn’t available in this Pi.");
    send("no-navigation");
    await run(3, ctx);
    expect((await response("no-navigation")).error).toBe("Rewind isn’t available in this Pi.");
    send("throw-late");
    await run(4, {
      ...ctx,
      ui: {
        ...ctx.ui,
        getEditorText: () => {
          throw new Error("no UI");
        },
      },
      navigateTree,
    });
    expect((await response("throw-late")).error).toBe("Rewind isn’t available in this Pi.");
    ctx.ui.getEditorText = () => {
      throw new Error("no UI");
    };
    send("throw");
    expect((await response("throw")).error).toBe("Rewind isn’t available in this Pi.");
    expect(navigateTree).toHaveBeenCalledOnce();
    pi.emit("session_shutdown", { reason: "quit" }, ctx);
    c.s.destroy();
  });
  it("listens like a holder, never quits Pi, and cleans up on shutdown", async () => {
    const pi = fakePi();
    pifiTerminal(pi);
    // PiFi's agent tools, but no policy hooks, in a Pi the user started.
    expect(pi.registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([
      "pifi_create_task",
      "pifi_send",
      "pifi_inbox",
      "pifi_peers",
      "pifi_read_session",
      "pifi_start_session",
      "pifi_stop_session",
    ]);
    expect(pi.on.mock.calls.some(([name]) => name === "tool_call")).toBe(false);
    const ctx = fakeCtx();
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const path = join(runtime, sockets()[0]!);
    await until(() => existsSync(`${path}.json`));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(`${path}.json`, "utf8"))).toMatchObject({
      pid: process.pid,
      cwd: "/tmp/project",
      client: expect.stringMatching(/^herdr:daily@/),
      sessionId: "nat-1",
      sessionFile: "/tmp/nat-1.jsonl",
    });
    // A second copy in the same process stays out of the way.
    const second = fakePi();
    pifiTerminal(second);
    second.emit("session_start", { reason: "startup" }, ctx);

    const c = control(path);
    await until(() => c.lines.some((l) => l.type === "extension_hello"));
    expect(c.lines[0]).toEqual({ type: "holder_status", piPid: process.pid });
    await until(() => c.lines.some((l) => l.type === "agent.hello"));
    expect(c.lines.find((l) => l.type === "agent.hello").capabilities).toMatchObject({
      agentTools: true,
      messageDelivery: true,
      toolPolicy: false,
    });
    c.send({ type: "get_state", id: "1" });
    await until(() => c.lines.some((l) => l.id === "1"));
    expect(c.lines.find((l) => l.id === "1")).toMatchObject({
      success: true,
      data: { sessionFile: "/tmp/nat-1.jsonl" },
    });
    c.send({ type: "holder_kill", signal: "SIGTERM" });
    c.send({ type: "shutdown", id: "2" });
    await until(() => c.lines.some((l) => l.id === "2"));
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.shutdown).not.toHaveBeenCalled();
    expect(sockets()).toHaveLength(1);

    pi.emit("session_shutdown", { reason: "quit" }, ctx);
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    const kinds = c.lines.map((l) => l.type);
    expect(kinds.indexOf("pi_shutdown")).toBeGreaterThan(-1);
    expect(kinds.indexOf("pi_shutdown")).toBeLessThan(kinds.indexOf("holder_exit"));
    expect(c.lines.find((l) => l.type === "pi_shutdown")).toEqual({
      type: "pi_shutdown",
      reason: "quit",
      signal: null,
    });
    expect(c.lines.find((l) => l.type === "holder_exit")).toEqual({
      type: "holder_exit",
      code: 0,
      signal: null,
      screen: [],
    });
    expect(sockets()).toHaveLength(0);
    expect(existsSync(`${path}.json`)).toBe(false);
    c.s.destroy();
  });

  it("runs agent tools through the host once it binds them", async () => {
    const pi = fakePi();
    pifiTerminal(pi);
    const ctx = fakeCtx();
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const c = control(join(runtime, sockets()[0]!));
    await until(() => c.lines.some((l) => l.type === "agent.hello"));
    const { runtimeId } = c.lines.find((l) => l.type === "agent.hello");
    const configure = (bindingId: string, features: string[]) => {
      c.send({
        type: "bridge.command",
        requestId: `configure-${bindingId}`,
        runtimeId,
        nativeSessionId: "nat-1",
        bindingId,
        method: "configure",
        args: {
          version: 1,
          sessionId: "ses_mine",
          runtimeId,
          nativeSessionId: "nat-1",
          bindingId,
          features,
          coordinatorConnected: true,
          policyRequired: false,
          sessionUrl: null,
        },
      });
      return until(() => c.lines.some((l) => l.requestId === `configure-${bindingId}`));
    };
    const inbox = pi.registerTool.mock.calls.find(([t]) => t.name === "pifi_inbox")![0];

    await configure("binding-1", ["agentRequests.v1"]);
    expect(c.lines.find((l) => l.requestId === "configure-binding-1")).toMatchObject({
      ok: true,
      result: { agentTools: true, messageDelivery: true, policyState: "unsupported" },
    });
    const result = inbox.execute("call-1", { limit: 5 }, undefined, undefined, ctx);
    await until(() => c.lines.some((l) => l.type === "agent.request"));
    const request = c.lines.find((l) => l.type === "agent.request");
    expect(request).toMatchObject({
      sessionId: "ses_mine",
      bindingId: "binding-1",
      toolCallId: "call-1",
      method: "inbox.read",
      args: { limit: 5 },
    });
    c.send({
      type: "agent.result",
      requestId: request.requestId,
      runtimeId,
      bindingId: "binding-1",
      ok: true,
      result: { messages: [] },
    });
    expect(await result).toMatchObject({ details: { messages: [] } });

    // Bound without agent requests (agents disabled on the coordinator): the tool fails at once.
    await configure("binding-2", []);
    await expect(inbox.execute("call-2", {}, undefined, undefined, ctx)).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    pi.emit("session_shutdown", {}, ctx);
    c.s.destroy();
  });

  it("reports the signal that ended Pi", async () => {
    const keep = () => {};
    process.on("SIGHUP", keep);
    try {
      const pi = fakePi();
      pifiTerminal(pi);
      const ctx = fakeCtx();
      pi.emit("session_start", { reason: "startup" }, ctx);
      await until(() => sockets().length === 1);
      const c = control(join(runtime, sockets()[0]!));
      await until(() => c.lines.some((l) => l.type === "extension_hello"));
      process.emit("SIGHUP", "SIGHUP");
      pi.emit("session_shutdown", { reason: "quit" }, ctx);
      await until(() => c.lines.some((l) => l.type === "pi_shutdown"));
      expect(c.lines.find((l) => l.type === "pi_shutdown")).toMatchObject({
        reason: "quit",
        signal: "SIGHUP",
      });
      c.s.destroy();
    } finally {
      process.off("SIGHUP", keep);
    }
  });

  it("announces the bridge again to a host that reattaches", async () => {
    const pi = fakePi();
    pifiTerminal(pi);
    const ctx = fakeCtx();
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const path = join(runtime, sockets()[0]!);
    const first = control(path);
    await until(() => first.lines.some((l) => l.type === "agent.hello"));
    const runtimeId = first.lines.find((l) => l.type === "agent.hello").runtimeId;
    // A host agent restart (a deploy) drops the control socket, then attaches again.
    first.s.destroy();
    await new Promise((r) => setTimeout(r, 20));
    const second = control(path);
    await until(() => second.lines.some((l) => l.type === "agent.hello"));
    expect(second.lines.find((l) => l.type === "agent.hello")).toMatchObject({
      runtimeId,
      nativeSessionId: "nat-1",
      capabilities: { resourceSnapshot: true },
    });
    pi.emit("session_shutdown", {}, ctx);
    second.s.destroy();
  });

  it("keeps the host attached across a reload, which announces the new bridge", async () => {
    const pi = fakePi();
    pifiTerminal(pi);
    const ctx = fakeCtx();
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    const path = join(runtime, sockets()[0]!);
    const c = control(path);
    await until(() => c.lines.some((l) => l.type === "agent.hello"));
    const before = c.lines.find((l) => l.type === "agent.hello").runtimeId;

    // Pi's /reload: the old extension shuts down, a fresh copy loads in the same process.
    pi.emit("session_shutdown", { reason: "reload" }, ctx);
    const next = fakePi();
    pifiTerminal(next);
    next.emit("session_start", { reason: "reload" }, ctx);
    await until(() => c.lines.some((l) => l.type === "agent.hello" && l.runtimeId !== before));
    expect(c.lines.some((l) => l.type === "holder_exit")).toBe(false);
    expect(sockets()).toEqual([path.split("/").pop()]);
    // The reloaded copy answers on the same connection.
    c.send({ type: "get_state", id: "after" });
    await until(() => c.lines.some((l) => l.id === "after"));
    expect(c.lines.find((l) => l.id === "after")).toMatchObject({ success: true });

    next.emit("session_shutdown", { reason: "quit" }, ctx);
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    expect(sockets()).toHaveLength(0);
    c.s.destroy();
  });

  it("replays what happened before the host attached", async () => {
    const pi = fakePi();
    pifiTerminal(pi);
    const ctx = fakeCtx();
    pi.emit("session_start", { reason: "startup" }, ctx);
    await until(() => sockets().length === 1);
    pi.emit("agent_start", {}, ctx);
    const c = control(join(runtime, sockets()[0]!));
    await until(() => c.lines.some((l) => l.type === "agent_start"));
    pi.emit("session_shutdown", {}, ctx);
    c.s.destroy();
  });

  it("inside a holder, leaves control to the copy the holder loaded", () => {
    process.env.PIFI_CONTROL_SOCKET = join(dir, "holder.sock");
    process.env.PIFI_TERMINAL_EXTENSION = join(dir, "other-copy.js");
    writeFileSync(join(dir, "other-copy.js"), "");
    try {
      const pi = fakePi();
      pifiTerminal(pi);
      // A global shim of another version neither connects nor blocks the holder's copy.
      expect(pi.registerTool).not.toHaveBeenCalled();
      expect((globalThis as any)[Symbol.for("pifi.terminal.loaded")]).toBeUndefined();
    } finally {
      delete process.env.PIFI_CONTROL_SOCKET;
      delete process.env.PIFI_TERMINAL_EXTENSION;
    }
  });

  it("does not enrol without a terminal", () => {
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    const pi = fakePi();
    pifiTerminal(pi);
    pi.emit("session_start", { reason: "startup" }, fakeCtx());
    expect(sockets()).toHaveLength(0);
  });

  it("a launched Pi writes its meta and installs no policy hooks", () => {
    // In a holder `pifi run` started (the holder itself is not needed here).
    const sock = join(runtime, "term-0000abcd.sock");
    process.env.PIFI_CONTROL_SOCKET = sock;
    process.env.PIFI_LAUNCH = "terminal";
    try {
      const pi = fakePi();
      pifiTerminal(pi);
      // Read once and taken out of the environment, like the other launch variables.
      expect(process.env.PIFI_LAUNCH).toBeUndefined();
      expect(pi.on.mock.calls.some(([name]) => name === "tool_call")).toBe(false);
      const ctx = fakeCtx();
      pi.emit("session_start", { reason: "startup" }, ctx);
      const meta = `${sock}.json`;
      expect(statSync(meta).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(meta, "utf8"))).toMatchObject({
        pid: process.pid,
        cwd: "/tmp/project",
        client: null,
        pane: null,
        sessionId: "nat-1",
        sessionFile: "/tmp/nat-1.jsonl",
      });
      // `/new`: the meta goes before Pi reports the shutdown, and names the new session after.
      pi.emit("session_shutdown", { reason: "new" }, ctx);
      expect(existsSync(meta)).toBe(false);
      const next = fakeCtx();
      Object.assign(next.sessionManager, {
        getSessionId: () => "nat-2",
        getSessionFile: () => "/tmp/nat-2.jsonl",
      });
      const again = fakePi();
      pifiTerminal(again);
      again.emit("session_start", { reason: "new" }, next);
      expect(JSON.parse(readFileSync(meta, "utf8"))).toMatchObject({
        sessionId: "nat-2",
        sessionFile: "/tmp/nat-2.jsonl",
      });
      // A reload keeps it; quitting removes it.
      again.emit("session_shutdown", { reason: "reload" }, next);
      expect(existsSync(meta)).toBe(true);
      again.emit("session_shutdown", { reason: "quit" }, next);
      expect(existsSync(meta)).toBe(false);
    } finally {
      delete process.env.PIFI_CONTROL_SOCKET;
    }
  });
});
