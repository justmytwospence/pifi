// @module-tag slow
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pifiTerminal, { sessionTotals } from "../src/bridge/pifi-terminal.js";

vi.mock("../src/bridge/fingerprint.js", async (original) => ({
  ...(await original<typeof import("../src/bridge/fingerprint.js")>()),
  tryBridgeFingerprint: () => "aaaaaaaaaaaaaaaa",
}));

interface Holder {
  server: Server;
  path: string;
  lines: any[];
  socket: () => Socket;
  send(obj: object): void;
}

let dir: string;
let holder: Holder;

async function startHolder(path = join(dir, "c.sock")): Promise<Holder> {
  const lines: any[] = [];
  let sock: Socket | null = null;
  const server = createServer((s) => {
    sock = s;
    let buf = "";
    s.setEncoding("utf8");
    s.on("data", (chunk: string) => {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        lines.push(JSON.parse(buf.slice(0, nl)));
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(path, () => r()));
  return {
    server,
    path,
    lines,
    socket: () => sock!,
    send: (obj) => sock!.write(`${JSON.stringify(obj)}\n`),
  };
}

async function until(pred: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function fakePi() {
  const handlers = new Map<string, ((e: any, c: any) => void)[]>();
  const bus = new Map<string, ((d: any) => void)[]>();
  return {
    handlers,
    events: {
      on: (ch: string, fn: (d: any) => void) => void bus.set(ch, [...(bus.get(ch) ?? []), fn]),
      emit: (ch: string, d: any) => {
        for (const fn of bus.get(ch) ?? []) fn(d);
      },
    },
    on: (name: string, fn: (e: any, c: any) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
    emit(name: string, event: any, ctx: any) {
      for (const fn of handlers.get(name) ?? []) fn({ type: name, ...event }, ctx);
    },
    sendUserMessage: vi.fn(),
    sendMessage: vi.fn(),
    appendEntry: vi.fn(),
    registerTool: vi.fn(),
    registerMessageRenderer: vi.fn(),
    setSessionName: vi.fn(),
    getSessionName: () => "named",
    commands: [] as any[],
    registered: new Map<string, any>(),
    registerCommand(name: string, def: any) {
      this.registered.set(name, def);
    },
    getCommands() {
      return this.commands;
    },
    setModel: vi.fn(async () => true),
    setThinkingLevel: vi.fn(),
    getThinkingLevel: () => "off",
  };
}

function fakeCtx(ui: any, overrides: Record<string, unknown> = {}) {
  let idle = true;
  return {
    cwd: "/tmp/project",
    ui,
    setIdle: (v: boolean) => {
      idle = v;
    },
    isIdle: () => idle,
    hasPendingMessages: () => false,
    abort: vi.fn(),
    shutdown: vi.fn(),
    sessionManager: {
      getSessionId: () => "nat-1",
      getSessionFile: () => "/tmp/nat-1.jsonl",
      getEntries: () => [],
    },
    ...overrides,
  };
}

/** A terminal ui whose dialogs resolve when the test says so (or default on abort). */
function fakeUi() {
  const calls: { method: string; args: any[]; resolve: (v: unknown) => void }[] = [];
  const dialog =
    (method: string, dflt: unknown) =>
    (...args: any[]) =>
      new Promise((resolve) => {
        const opts = method === "editor" ? undefined : args[2];
        opts?.signal?.addEventListener("abort", () => resolve(dflt));
        calls.push({ method, args, resolve });
      });
  return {
    calls,
    ui: {
      select: dialog("select", undefined),
      confirm: dialog("confirm", false),
      input: dialog("input", undefined),
      editor: dialog("editor", undefined),
      notify: vi.fn(),
      setStatus: vi.fn(),
      setWidget: vi.fn(),
      setTitle: vi.fn(),
    } as Record<string, any>,
  };
}

async function load(ui: any, ctxOverrides: Record<string, unknown> = {}) {
  const pi = fakePi();
  pifiTerminal(pi);
  await until(() => holder.lines.some((l) => l.role === "extension"));
  const ctx = fakeCtx(ui, ctxOverrides);
  pi.emit("session_start", { reason: "startup" }, ctx);
  await until(() => holder.lines.some((l) => l.type === "extension_hello"));
  return { pi, ctx };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "sy-ext-"));
  holder = await startHolder();
  process.env.PIFI_CONTROL_SOCKET = holder.path;
});

afterEach(() => {
  delete process.env.PIFI_CONTROL_SOCKET;
  holder.socket()?.destroy();
  holder.server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("pifi terminal extension", () => {
  it("registers coordination renderers once for an active terminal extension", async () => {
    const { ui } = fakeUi();
    const { pi } = await load(ui);
    expect(pi.registerMessageRenderer).toHaveBeenCalledTimes(2);
    expect(pi.registerMessageRenderer.mock.calls.map(([type]) => type)).toEqual([
      "pifi-inbox",
      "pifi-completion",
    ]);
    await pifiTerminal(pi, { fresh: true });
    expect(pi.registerMessageRenderer).toHaveBeenCalledTimes(2);
  });

  it("exposes live read-only resources even without editor guard or delivery negotiation", async () => {
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui, { isProjectTrusted: () => false });
    pi.commands = [
      { name: "extension", source: "extension", sourceInfo: { path: "/tmp/plugin.ts" } },
      { name: "prompt", source: "prompt", sourceInfo: { path: "/tmp/private-prompt.md" } },
    ];
    await until(() => holder.lines.some((l) => l.type === "agent.hello"));
    const hello = holder.lines.find((l) => l.type === "agent.hello");
    expect(hello.capabilities).toMatchObject({ resourceSnapshot: true, editorDraftGuard: false });
    const header = {
      type: "bridge.command",
      runtimeId: hello.runtimeId,
      nativeSessionId: "nat-1",
      bindingId: "binding",
    };
    holder.send({
      ...header,
      requestId: "configure",
      method: "configure",
      args: {
        version: 1,
        sessionId: "session",
        runtimeId: hello.runtimeId,
        nativeSessionId: "nat-1",
        bindingId: "binding",
        features: [],
        coordinatorConnected: false,
        policyRequired: false,
        sessionUrl: null,
      },
    });
    await until(() => holder.lines.some((l) => l.requestId === "configure"));
    pi.emit("ui_prompt_start", { kind: "custom" }, ctx);
    holder.send({ ...header, requestId: "read", method: "resources.snapshot", args: {} });
    await until(() => holder.lines.some((l) => l.requestId === "read"));
    expect(holder.lines.find((l) => l.requestId === "read")).toMatchObject({
      ok: true,
      result: {
        cwd: "/tmp/project",
        projectTrusted: false,
        reportedExtensionPaths: ["/tmp/plugin.ts"],
        hasEditorDraft: true,
        pendingDialogs: 1,
      },
    });
    pi.emit("session_shutdown", { reason: "new" }, ctx);
    await until(() => holder.lines.some((l) => l.type === "pi_shutdown"));
    expect(holder.lines.find((l) => l.type === "pi_shutdown")).toEqual({
      type: "pi_shutdown",
      reason: "new",
      signal: null,
    });
  });

  it.each(["busy", "dialog"])(
    "rejects native reload with %s without queueing a command",
    async (reason) => {
      const { ui } = fakeUi();
      ui.getEditorText = () => "";
      const { pi, ctx } = await load(ui);
      if (reason === "busy") ctx.setIdle(false);
      if (reason === "dialog") pi.emit("ui_prompt_start", { kind: "custom" }, ctx);
      holder.send({ type: "reload", id: "guarded" });
      await until(() => holder.lines.some((l) => l.id === "guarded"));
      expect(holder.lines.find((l) => l.id === "guarded").success).toBe(false);
      expect(pi.sendUserMessage).not.toHaveBeenCalled();
    },
  );

  it("fences automatic reloads and rechecks quiet, draft, holds and attachment at execution", async () => {
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    let input: (data: string) => unknown = () => {};
    let draft = "";
    const { ui } = fakeUi();
    ui.getEditorText = () => draft;
    ui.onTerminalInput = (fn: typeof input) => {
      input = fn;
      return () => {};
    };
    try {
      const { pi, ctx } = await load(ui);
      const hello = holder.lines.find((l) => l.type === "extension_hello");
      expect(hello.safeReload).toBe(true);
      await until(() => holder.lines.some((l) => l.type === "agent.hello"));
      const agent = holder.lines.find((l) => l.type === "agent.hello");
      const identity = {
        runtimeId: agent.runtimeId,
        nativeSessionId: "nat-1",
        bindingId: "binding",
      };
      holder.send({
        type: "bridge.command",
        ...identity,
        requestId: "configure-auto",
        method: "configure",
        args: {
          version: 1,
          sessionId: "session",
          ...identity,
          features: [],
          coordinatorConnected: false,
          policyRequired: false,
          sessionUrl: null,
        },
      });
      await until(() => holder.lines.some((l) => l.requestId === "configure-auto"));
      const send = async (id: string, targetFingerprint: string) => {
        holder.send({ type: "reload_if_safe", id, ...identity, targetFingerprint });
        await until(() => holder.lines.some((l) => l.id === id));
        return holder.lines.find((l) => l.id === id);
      };
      for (const target of ["bad", "AAAAAAAAAAAAAAAA", "aaaaaaaaaaaaaaaa"]) {
        expect((await send(`bad-${target}`, target)).success).toBe(false);
      }
      const target = "bbbbbbbbbbbbbbbb";
      expect((await send("quiet", target)).data.state).toBe("deferred");
      now = 5000;
      draft = " ";
      expect((await send("draft", target)).data.state).toBe("deferred");
      draft = "";
      ctx.setIdle(false);
      expect((await send("busy", target)).data.state).toBe("deferred");
      ctx.setIdle(true);
      ctx.hasPendingMessages = () => true;
      expect((await send("queued", target)).data.state).toBe("deferred");
      ctx.hasPendingMessages = () => false;
      pi.emit("ui_prompt_start", { kind: "custom" }, ctx);
      expect((await send("dialog", target)).data.state).toBe("deferred");
      pi.emit("ui_prompt_end", { kind: "custom" }, ctx);
      pi.emit("session_before_compact", { reason: "manual" }, ctx);
      expect((await send("compact", target)).data.state).toBe("deferred");
      pi.emit("session_compact_failed", { aborted: true }, ctx);
      pi.events.on("pi:reload-readiness:v1", (probe) => probe.hold());
      expect((await send("hold", target)).data.state).toBe("deferred");
      // A fresh extension has no peer hold; its queued command must still recheck input.
      pi.emit("session_shutdown", { reason: "new" }, ctx);
      const fresh = await load(ui);
      now += 5000;
      await until(() => holder.lines.filter((l) => l.type === "agent.hello").length >= 2);
      const next = holder.lines.filter((l) => l.type === "agent.hello").at(-1);
      const nextIdentity = { ...identity, runtimeId: next.runtimeId };
      holder.send({
        type: "bridge.command",
        ...nextIdentity,
        requestId: "configure-next",
        method: "configure",
        args: {
          version: 1,
          sessionId: "session",
          ...nextIdentity,
          features: [],
          coordinatorConnected: false,
          policyRequired: false,
          sessionUrl: null,
        },
      });
      await until(() => holder.lines.some((l) => l.requestId === "configure-next"));
      holder.send({
        type: "reload_if_safe",
        id: "race",
        ...nextIdentity,
        targetFingerprint: target,
      });
      await until(() => fresh.pi.sendUserMessage.mock.calls.length === 1);
      input("paste");
      const token = fresh.pi.sendUserMessage.mock.calls[0]![0].split(" ")[1];
      const reload = vi.fn();
      await fresh.pi.registered.get("pifi-internal").handler(token, { ...fresh.ctx, reload });
      await until(() => holder.lines.some((l) => l.id === "race"));
      expect(holder.lines.find((l) => l.id === "race").data.state).toBe("deferred");
      expect(reload).not.toHaveBeenCalled();
      now += 5000;
      holder.send({
        type: "reload_if_safe",
        id: "start",
        ...nextIdentity,
        targetFingerprint: target,
      });
      await until(() => fresh.pi.sendUserMessage.mock.calls.length === 2);
      const startedToken = fresh.pi.sendUserMessage.mock.calls[1]![0].split(" ")[1];
      let finishReload!: () => void;
      const inFlightReload = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishReload = resolve;
          }),
      );
      const started = fresh.pi.registered
        .get("pifi-internal")
        .handler(startedToken, { ...fresh.ctx, reload: inFlightReload });
      await until(() => holder.lines.some((l) => l.id === "start"));
      expect(holder.lines.find((l) => l.id === "start").data.state).toBe("started");
      holder.send({
        type: "reload_if_safe",
        id: "concurrent",
        ...nextIdentity,
        targetFingerprint: target,
      });
      await until(() => holder.lines.some((l) => l.id === "concurrent"));
      expect(holder.lines.find((l) => l.id === "concurrent").data.state).toBe("deferred");
      finishReload();
      await started;
      holder.send({
        type: "reload_if_safe",
        id: "detached",
        ...nextIdentity,
        targetFingerprint: target,
      });
      await until(() => fresh.pi.sendUserMessage.mock.calls.length === 3);
      holder.send({ type: "control_attached" });
      await until(() => holder.lines.filter((l) => l.type === "extension_hello").length >= 3);
      const second = fresh.pi.sendUserMessage.mock.calls[2]![0].split(" ")[1];
      await fresh.pi.registered.get("pifi-internal").handler(second, { ...fresh.ctx, reload });
      expect(reload).not.toHaveBeenCalled();
      expect(holder.lines.some((l) => l.id === "detached")).toBe(false);
      fresh.pi.emit("session_shutdown", { reason: "new" }, fresh.ctx);
    } finally {
      clock.mockRestore();
      delete (process.stdin as any).isTTY;
    }
  });

  it("carries the terminal draft across the reload", async () => {
    const { ui } = fakeUi();
    ui.getEditorText = () => "keep this draft";
    const { pi, ctx } = await load(ui);
    holder.send({ type: "reload", id: "r" });
    await until(() => pi.sendUserMessage.mock.calls.length === 1);
    const command = pi.sendUserMessage.mock.calls[0]![0] as string;
    const reload = vi.fn();
    await pi.registered.get("pifi-internal").handler(command.split(" ")[1], { ...ctx, reload });
    await until(() => holder.lines.some((l) => l.id === "r"));
    expect(holder.lines.find((l) => l.id === "r").success).toBe(true);
    expect(reload).toHaveBeenCalled();
    // The reloaded editor starts empty; the bridge puts the draft back.
    let text = "";
    const setEditorText = vi.fn((t: string) => {
      text = t;
    });
    pi.emit(
      "session_start",
      { reason: "reload" },
      {
        ...ctx,
        ui: { ...ctx.ui, getEditorText: () => text, setEditorText },
      },
    );
    await until(() => setEditorText.mock.calls.length === 1);
    expect(text).toBe("keep this draft");
  });

  it("does nothing without a control socket", () => {
    delete process.env.PIFI_CONTROL_SOCKET;
    const pi = fakePi();
    pifiTerminal(pi);
    expect(pi.handlers.size).toBe(0);
  });

  it("announces capabilities, reattaches with the same runtime and marks interactive input", async () => {
    const { ui } = fakeUi();
    ui.getEditorText = () => "";
    const { pi, ctx } = await load(ui);
    await until(() => holder.lines.some((l) => l.type === "agent.hello"));
    const hello = holder.lines.find((l) => l.type === "agent.hello");
    expect(hello).toMatchObject({
      mode: "terminal",
      nativeSessionId: "nat-1",
      capabilities: {
        agentTools: true,
        messageDelivery: true,
        editorDraftGuard: true,
        toolPolicy: true,
      },
    });
    expect(pi.registerTool.mock.calls.map(([tool]: [{ name: string }]) => tool.name)).toEqual([
      "pifi_create_task",
      "pifi_send",
      "pifi_inbox",
      "pifi_peers",
      "pifi_read_session",
      "pifi_start_session",
      "pifi_stop_session",
    ]);
    pi.emit("input", { source: "interactive", text: "hello" }, ctx);
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "pifi-human-input",
      expect.objectContaining({ version: 1, humanInputId: expect.any(String) }),
    );
    const count = holder.lines.filter((l) => l.type === "agent.hello").length;
    holder.send({ type: "control_attached" });
    await until(() => holder.lines.filter((l) => l.type === "agent.hello").length > count);
    expect(holder.lines.filter((l) => l.type === "agent.hello").at(-1).runtimeId).toBe(
      hello.runtimeId,
    );
  });

  it("a held Pi writes the meta for the session it switches to, never for its first", async () => {
    const meta = `${holder.path}.json`;
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui);
    expect(holder.lines.find((l) => l.type === "extension_hello")).toMatchObject({
      switchMeta: true,
    });
    // PiFi started it: its first session has a record already.
    expect(existsSync(meta)).toBe(false);
    pi.emit("session_shutdown", { reason: "new" }, ctx);
    const next = fakePi();
    pifiTerminal(next);
    await until(() => holder.lines.filter((l) => l.role === "extension").length >= 2);
    const nextCtx = fakeCtx(ui, {
      sessionManager: {
        getSessionId: () => "nat-2",
        getSessionFile: () => "/tmp/nat-2.jsonl",
        getEntries: () => [],
      },
    });
    next.emit("session_start", { reason: "new" }, nextCtx);
    await until(() => existsSync(meta));
    expect(JSON.parse(readFileSync(meta, "utf8"))).toMatchObject({
      pid: process.pid,
      sessionId: "nat-2",
      sessionFile: "/tmp/nat-2.jsonl",
    });
    // Gone before the host hears of the next switch: the old meta is never adopted again.
    const shutdowns = holder.lines.filter((l) => l.type === "pi_shutdown").length;
    next.emit("session_shutdown", { reason: "resume" }, nextCtx);
    expect(existsSync(meta)).toBe(false);
    await until(() => holder.lines.filter((l) => l.type === "pi_shutdown").length > shutdowns);
  });

  it("announces a changed native session without claiming a missing draft guard", async () => {
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui);
    await until(() => holder.lines.some((l) => l.type === "agent.hello"));
    const first = holder.lines.find((l) => l.type === "agent.hello");
    expect(first.capabilities.editorDraftGuard).toBe(false);
    const next = fakeCtx(ui, {
      sessionManager: {
        getSessionId: () => "nat-2",
        getSessionFile: () => null,
        getEntries: () => [],
        getBranch: () => [],
      },
    });
    pi.emit("session_start", { reason: "switch" }, next);
    await until(() =>
      holder.lines.some((l) => l.type === "agent.hello" && l.nativeSessionId === "nat-2"),
    );
    expect(
      holder.lines.find((l) => l.type === "agent.hello" && l.nativeSessionId === "nat-2").runtimeId,
    ).toBe(first.runtimeId);
    expect(ctx).not.toBe(next);
  });

  it("lets a remote answer win a select and closes the terminal dialog", async () => {
    const { ui, calls } = fakeUi();
    await load(ui);
    expect(holder.lines.find((l) => l.type === "extension_hello").remoteDialogs).toBe(true);
    const result = ui.select("Pick", ["A", "B"]);
    await until(() => holder.lines.some((l) => l.type === "extension_ui_request"));
    const req = holder.lines.find((l) => l.type === "extension_ui_request");
    expect(req).toMatchObject({ method: "select", title: "Pick", options: ["A", "B"] });
    await until(() => calls.length === 1);
    holder.send({ type: "extension_ui_response", id: req.id, value: "B" });
    expect(await result).toBe("B");
    expect(calls[0]!.args[2].signal.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(holder.lines.some((l) => l.type === "extension_ui_closed")).toBe(false);
  });

  it("retries its connect and announces itself once the holder listens", async () => {
    const late = join(dir, "late.sock");
    process.env.PIFI_CONTROL_SOCKET = late;
    const pi = fakePi();
    pifiTerminal(pi);
    pi.emit("session_start", { reason: "startup" }, fakeCtx(fakeUi().ui));
    await new Promise((r) => setTimeout(r, 300));
    const lateHolder = await startHolder(late);
    try {
      await until(() => lateHolder.lines.some((l) => l.type === "extension_hello"));
      expect(lateHolder.lines[0]).toMatchObject({ role: "extension" });
    } finally {
      lateHolder.socket()?.destroy();
      lateHolder.server.close();
    }
  });

  it("announces itself again before re-sending pending dialogs when a control attaches", async () => {
    const { ui } = fakeUi();
    await load(ui);
    void ui.input("Name?");
    const requests = () => holder.lines.filter((l) => l.type === "extension_ui_request");
    await until(() => requests().length === 1);
    const mark = holder.lines.length;
    holder.send({ type: "control_attached" });
    await until(() => requests().length === 2);
    const after = holder.lines.slice(mark);
    const helloAt = after.findIndex((l) => l.type === "extension_hello");
    const modelAt = after.findIndex((l) => l.type === "model_state");
    const requestAt = after.findIndex((l) => l.type === "extension_ui_request");
    expect(helloAt).toBeGreaterThanOrEqual(0);
    expect(after[helloAt]).toMatchObject({ remoteDialogs: true, sessionId: expect.any(String) });
    expect(helloAt).toBeLessThan(modelAt);
    expect(modelAt).toBeLessThan(requestAt);
  });

  it("control_attached before session_start sends no hello", async () => {
    pifiTerminal(fakePi());
    await until(() => holder.lines.some((l) => l.role === "extension"));
    holder.send({ type: "control_attached" });
    await new Promise((r) => setTimeout(r, 50));
    expect(holder.lines.some((l) => l.type === "extension_hello")).toBe(false);
  });

  it("answers argument completions from Pi's autocomplete provider", async () => {
    const { ui } = fakeUi();
    const provider = {
      getSuggestions: vi.fn(async () => ({ items: [{ value: "on", label: "on" }], prefix: "o" })),
    };
    ui.addAutocompleteProvider = vi.fn((f: (c: unknown) => unknown) => f(provider));
    await load(ui);
    const reply = async (cmd: object & { id: string }) => {
      holder.send(cmd);
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === cmd.id));
      return holder.lines.find((l) => l.type === "response" && l.id === cmd.id);
    };
    expect(await reply({ type: "complete", id: "c1", text: "/status o" })).toMatchObject({
      success: true,
      data: { items: [{ value: "on", label: "on", description: null }], prefix: "o" },
    });
    expect((await reply({ type: "complete", id: "c2", text: "/status" })).data.items).toEqual([]);
  });

  it("runs web views and reload through the hidden command", async () => {
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui);
    pi.commands = [
      { name: "tasks", source: "extension" },
      { name: "plain", source: "extension" },
      { name: "pifi-internal", source: "extension" },
    ];
    const reply = async (cmd: object & { id: string }) => {
      holder.send(cmd);
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === cmd.id));
      return holder.lines.find((l) => l.type === "response" && l.id === cmd.id);
    };
    expect(
      (await reply({ type: "get_commands", id: "g1" })).data.commands.map((c: any) => c.name),
    ).toEqual(["tasks", "plain"]);
    const view = { title: "T", body: { t: "text", text: "x" } };
    pi.events.on("pifi.web-command.v1", (req: any) => {
      if (req.name !== "tasks") return;
      if (req.probe) req.accept = true;
      else req.view = Promise.resolve(view);
    });
    holder.send({ type: "prompt", id: "p1", message: "/tasks" });
    await until(() => pi.sendUserMessage.mock.calls.length === 1);
    const text = pi.sendUserMessage.mock.calls[0]![0] as string;
    expect(text).toMatch(/^\/pifi-internal /);
    expect(pi.sendUserMessage.mock.calls[0]![1]).toEqual({ expandPromptTemplates: true });
    await pi.registered.get("pifi-internal").handler(text.split(" ")[1], {});
    await until(() => holder.lines.some((l) => l.type === "response" && l.id === "p1"));
    expect(holder.lines.find((l) => l.id === "p1").data).toEqual({ disposition: "view", view });

    pi.sendUserMessage.mockClear();
    holder.send({ type: "prompt", id: "p2", message: "/plain x" });
    await until(() => holder.lines.some((l) => l.id === "p2"));
    expect(pi.sendUserMessage).toHaveBeenCalledWith("/plain x", { expandPromptTemplates: true });
    expect(holder.lines.find((l) => l.id === "p2").data.disposition).toBe("handled");

    pi.sendUserMessage.mockClear();
    const reload = vi.fn();
    ctx.ui.getEditorText = () => "";
    holder.send({ type: "reload", id: "r1" });
    await until(() => pi.sendUserMessage.mock.calls.length === 1);
    expect(holder.lines.some((l) => l.id === "r1")).toBe(false);
    const t2 = pi.sendUserMessage.mock.calls[0]![0] as string;
    await pi.registered.get("pifi-internal").handler(t2.split(" ")[1], { ...ctx, reload });
    await until(() => holder.lines.some((l) => l.id === "r1"));
    expect(holder.lines.find((l) => l.id === "r1").success).toBe(true);
    expect(reload).toHaveBeenCalled();
  });

  describe("navigate_tree", () => {
    const userEntry = { id: "e1", type: "message", message: { role: "user", content: "hello" } };
    const sm = (over: Record<string, unknown> = {}) => ({
      getSessionId: () => "nat-1",
      getSessionFile: () => "/tmp/nat-1.jsonl",
      getEntries: () => [],
      getEntry: (id: string) => (id === "e1" ? userEntry : undefined),
      getBranch: () => [userEntry],
      getLeafId: () => "leaf-1",
      ...over,
    });
    const reply = async (cmd: object & { id: string }) => {
      holder.send(cmd);
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === cmd.id));
      return holder.lines.find((l) => l.type === "response" && l.id === cmd.id);
    };
    const nav = { type: "navigate_tree", entryId: "e1", summarize: false, instructions: null };

    it("refuses a changed session file, a busy session, an open dialog and an unknown entry", async () => {
      const { ui } = fakeUi();
      const { ctx } = await load(ui, { sessionManager: sm() });
      expect((await reply({ ...nav, id: "n1", sessionFile: "/other.jsonl" })).error).toBe(
        "The session changed; reload and try again",
      );
      ctx.setIdle(false);
      expect((await reply({ ...nav, id: "n2", sessionFile: "/tmp/nat-1.jsonl" })).error).toBe(
        "Wait for the current reply to finish",
      );
      ctx.setIdle(true);
      expect(
        (await reply({ ...nav, id: "n3", entryId: "zzz", sessionFile: "/tmp/nat-1.jsonl" })).error,
      ).toBe("That message is not in this session");
      void ctx.ui.select("Pick", ["a"]);
      await until(() => holder.lines.some((l) => l.type === "extension_ui_request"));
      expect((await reply({ ...nav, id: "n4", sessionFile: "/tmp/nat-1.jsonl" })).error).toBe(
        "Answer the open dialog first",
      );
    });

    it("runs navigateTree through the hidden command and returns the branch and editor text", async () => {
      const { ui } = fakeUi();
      const { pi } = await load(ui, { sessionManager: sm() });
      holder.send({
        ...nav,
        id: "n5",
        summarize: true,
        instructions: "be brief",
        sessionFile: "/tmp/nat-1.jsonl",
      });
      await until(() => pi.sendUserMessage.mock.calls.length === 1);
      const token = (pi.sendUserMessage.mock.calls[0]![0] as string).split(" ")[1];
      const navigateTree = vi.fn(async () => ({ cancelled: false }));
      await pi.registered.get("pifi-internal").handler(token, { navigateTree });
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === "n5"));
      expect(navigateTree).toHaveBeenCalledWith("e1", {
        summarize: true,
        customInstructions: "be brief",
      });
      const r = holder.lines.find((l) => l.type === "response" && l.id === "n5");
      expect(r.data).toEqual({ leafId: "leaf-1", editorText: "hello", entries: [userEntry] });
    });

    it("reports a cancelled summary", async () => {
      const { ui } = fakeUi();
      const { pi } = await load(ui, { sessionManager: sm() });
      holder.send({ ...nav, id: "n6", summarize: true, sessionFile: "/tmp/nat-1.jsonl" });
      await until(() => pi.sendUserMessage.mock.calls.length === 1);
      const token = (pi.sendUserMessage.mock.calls[0]![0] as string).split(" ")[1];
      await pi.registered
        .get("pifi-internal")
        .handler(token, { navigateTree: async () => ({ cancelled: true }) });
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === "n6"));
      expect(holder.lines.find((l) => l.type === "response" && l.id === "n6").error).toBe(
        "Summary cancelled",
      );
    });

    it("sends the leaf on session_start, turn_end, agent_settled and session_tree", async () => {
      const { ui } = fakeUi();
      const { pi, ctx } = await load(ui, { sessionManager: sm() });
      const leaves = () => holder.lines.filter((l) => l.type === "leaf").length;
      await until(() => leaves() === 1);
      for (const [i, ev] of ["turn_end", "agent_settled", "session_tree"].entries()) {
        pi.emit(ev, {}, ctx);
        await until(() => leaves() === i + 2);
      }
      expect(holder.lines.find((l) => l.type === "leaf").leafId).toBe("leaf-1");
    });
  });

  it("answers empty completions without an autocomplete API", async () => {
    const { ui } = fakeUi();
    await load(ui);
    holder.send({ type: "complete", id: "c3", text: "/status o" });
    await until(() => holder.lines.some((l) => l.type === "response" && l.id === "c3"));
    expect(holder.lines.find((l) => l.id === "c3").data.items).toEqual([]);
  });

  it("offers web-only dialogs over pi.events", async () => {
    const { ui, calls } = fakeUi();
    const entries: any[] = [];
    const sessionManager = {
      getSessionId: () => "nat-1",
      getSessionFile: () => "/tmp/nat-1.jsonl",
      getEntries: () => entries,
    };
    const { pi } = await load(ui, { sessionManager });
    entries.push({ type: "custom", id: "approval-marker", customType: "test:approval" });
    const req: any = { version: 1 };
    pi.events.emit("pifi.remote-ui.v1", req);
    expect(req.ui).toBeTruthy();
    const result = req.ui.select("Q", ["A", "B"], {});
    await until(() => holder.lines.some((l) => l.type === "extension_ui_request"));
    const markerIndex = holder.lines.findIndex(
      (l) => l.type === "entry_appended" && l.entry?.id === "approval-marker",
    );
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    expect(markerIndex).toBeLessThan(
      holder.lines.findIndex((l) => l.type === "extension_ui_request"),
    );
    expect(calls.length).toBe(0);
    pi.emit("ui_prompt_start", { kind: "custom", title: "x" }, null);
    await until(() => holder.lines.some((l) => l.type === "ui_prompt"));
    expect(holder.lines.find((l) => l.type === "ui_prompt").remoteBacked).toBe(true);
    const id = holder.lines.find((l) => l.type === "extension_ui_request").id;
    holder.send({ type: "extension_ui_response", id, value: "B" });
    expect(await result).toBe("B");
    const initial = req.ui.select("Q1", ["A", "B"], { initial: "B" });
    await until(() =>
      holder.lines.some((l) => l.type === "extension_ui_request" && l.title === "Q1"),
    );
    const q1 = holder.lines.find((l) => l.type === "extension_ui_request" && l.title === "Q1");
    expect(q1).toMatchObject({ options: ["A", "B"], initial: "B" });
    holder.send({ type: "extension_ui_response", id: q1.id, value: "B" });
    expect(await initial).toBe("B");
    const ac = new AbortController();
    const second = req.ui.select("Q2", ["A"], { signal: ac.signal });
    ac.abort("terminal");
    expect(await second).toBeUndefined();
    await until(() => holder.lines.some((l) => l.type === "extension_ui_closed"));
    expect(holder.lines.find((l) => l.type === "extension_ui_closed").by).toBe("terminal");
    expect(
      holder.lines.filter((l) => l.type === "entry_appended" && l.entry?.id === "approval-marker"),
    ).toHaveLength(1);
  });

  it("reports a dialog answered in the terminal", async () => {
    const { ui, calls } = fakeUi();
    await load(ui);
    const result = ui.confirm("Sure?", "Really");
    await until(() => calls.length === 1);
    calls[0]!.resolve(true);
    expect(await result).toBe(true);
    await until(() => holder.lines.some((l) => l.type === "extension_ui_closed"));
    expect(holder.lines.find((l) => l.type === "extension_ui_closed")).toMatchObject({
      by: "terminal",
    });
  });

  it("dismisses the terminal editor with Esc when answered remotely", async () => {
    const { ui, calls } = fakeUi();
    await load(ui);
    const result = ui.editor("Write", "pre");
    await until(() => holder.lines.some((l) => l.type === "extension_ui_request"));
    const req = holder.lines.find((l) => l.type === "extension_ui_request");
    expect(req).toMatchObject({ method: "editor", prefill: "pre" });
    holder.send({ type: "extension_ui_response", id: req.id, value: "text" });
    await until(() => holder.lines.some((l) => l.type === "holder_keys"));
    expect(holder.lines.find((l) => l.type === "holder_keys").data).toBe("\u001b");
    calls[0]!.resolve(undefined);
    expect(await result).toBe("text");
    expect(holder.lines.some((l) => l.type === "extension_ui_closed")).toBe(false);
  });

  describe("editors answered remotely, in Pi's dialog stack", () => {
    /** `ui` with Pi's stack: a key goes to the last open dialog. */
    async function stacked() {
      const { ui } = fakeUi();
      const open: { title: string; close: (v: unknown) => void }[] = [];
      const dialog =
        (dflt: unknown) =>
        (title: string, _second?: unknown, opts?: any): Promise<unknown> =>
          new Promise((resolve) => {
            const entry = {
              title,
              close: (v: unknown) => {
                open.splice(open.indexOf(entry), 1);
                resolve(v);
              },
            };
            opts?.signal?.addEventListener("abort", () => entry.close(dflt));
            open.push(entry);
          });
      ui.select = dialog(undefined);
      ui.editor = dialog(undefined);
      ui.custom = (title: any) => dialog(undefined)(title);
      await load(ui);
      const keys = () => holder.lines.filter((l) => l.type === "holder_keys").length;
      return {
        ui,
        open,
        keys,
        titles: () => open.map((d) => d.title),
        /** The holder's Esc reaches Pi. */
        esc: () => open.at(-1)?.close(undefined),
        answer: async (title: string, value: string) => {
          const request = () =>
            holder.lines.find((l) => l.type === "extension_ui_request" && l.title === title);
          await until(() => request() !== undefined);
          holder.send({ type: "extension_ui_response", id: request().id, value });
        },
        closed: () => holder.lines.filter((l) => l.type === "extension_ui_closed"),
      };
    }
    const settle = () => new Promise((r) => setTimeout(r, 40));

    it("opens the caller's next editor only after Esc closed the answered one", async () => {
      const t = await stacked();
      const flow = (async () => [await t.ui.editor("one"), await t.ui.editor("two")])();
      await t.answer("one", "first");
      await until(() => t.keys() === 1);
      await settle();
      expect(t.titles()).toEqual(["one"]);
      t.esc();
      await until(() => t.titles().includes("two"));
      expect(t.titles()).toEqual(["two"]);
      await t.answer("two", "second");
      await until(() => t.keys() === 2);
      t.esc();
      expect(await flow).toEqual(["first", "second"]);
      expect(t.open).toEqual([]);
      expect(t.closed()).toEqual([]);
    });

    it("holds another caller's dialog while the Esc is on its way", async () => {
      const t = await stacked();
      const first = t.ui.editor("one");
      await t.answer("one", "first");
      await until(() => t.keys() === 1);
      const second = t.ui.select("two", ["A"]);
      const custom = t.ui.custom("three");
      // It can be answered remotely before the terminal shows it.
      const third = t.ui.editor("four");
      await t.answer("four", "fourth");
      expect(await third).toBe("fourth");
      expect(t.titles()).toEqual(["one"]);
      t.esc();
      expect(await first).toBe("first");
      await until(() => t.open.length === 2);
      expect(t.titles().sort()).toEqual(["three", "two"]);
      t.open.find((d) => d.title === "three")!.close("done");
      expect(await custom).toBe("done");
      await t.answer("two", "A");
      expect(await second).toBe("A");
      await settle();
      expect(t.titles()).toEqual([]);
      expect(t.keys()).toBe(1);
    });

    it.each(["select", "custom"])(
      "never sends Esc to a %s dialog above the answered editor",
      async (kind) => {
        const t = await stacked();
        const editor = t.ui.editor("under");
        await until(() => t.open.length === 1);
        const above = t.ui[kind]("above", ["A"]);
        await until(() => t.open.length === 2);
        await t.answer("under", "text");
        expect(await editor).toBe("text");
        await settle();
        expect(t.keys()).toBe(0);
        t.open[1]!.close("A");
        expect(await above).toBe("A");
        // Visible again: now the key is its own.
        await until(() => t.keys() === 1);
        t.esc();
        await settle();
        expect(t.open).toEqual([]);
        expect(t.keys()).toBe(1);
      },
    );

    it("delivers the answer when the Esc never closes the editor", async () => {
      const t = await stacked();
      const result = t.ui.editor("one");
      await until(() => t.open.length === 1);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const id = await vi.waitFor(() => {
          const request = holder.lines.find((l) => l.type === "extension_ui_request");
          expect(request).toBeDefined();
          return request.id;
        });
        holder.send({ type: "extension_ui_response", id, value: "kept" });
        await vi.waitFor(() => expect(t.keys()).toBe(1));
        await vi.advanceTimersByTimeAsync(5000);
        expect(await result).toBe("kept");
      } finally {
        vi.useRealTimers();
      }
      // The next dialog still opens, and closing it tries the leftover editor again.
      const next = t.ui.select("two", ["A"]);
      await until(() => t.open.length === 2);
      t.open[1]!.close("A");
      expect(await next).toBe("A");
      await until(() => t.keys() === 2);
    });
  });

  it("re-sends pending dialogs when a control attaches", async () => {
    const { ui } = fakeUi();
    await load(ui);
    void ui.input("Name?", "type");
    await until(() => holder.lines.filter((l) => l.type === "extension_ui_request").length === 1);
    holder.send({ type: "control_attached" });
    await until(() => holder.lines.filter((l) => l.type === "extension_ui_request").length === 2);
  });

  it("reports no remote dialogs when the ui cannot be patched", async () => {
    const { ui } = fakeUi();
    Object.freeze(ui);
    await load(ui);
    expect(holder.lines.find((l) => l.type === "extension_hello").remoteDialogs).toBe(false);
  });

  it("forwards fire-and-forget ui in RPC shape", async () => {
    const { ui } = fakeUi();
    await load(ui);
    ui.setStatus("k", "v");
    await until(() => holder.lines.some((l) => l.method === "setStatus"));
    expect(holder.lines.find((l) => l.method === "setStatus")).toMatchObject({
      type: "extension_ui_request",
      statusKey: "k",
      statusText: "v",
    });
  });

  it("answers commands: prompt, slash commands, busy prompts, steer, stats", async () => {
    const { ui } = fakeUi();
    const entries = [
      {
        type: "message",
        message: { role: "assistant", usage: { totalTokens: 10, cost: { total: 0.5 } } },
      },
      {
        type: "message",
        message: { role: "toolResult", usage: { totalTokens: 5, cost: { total: 0.25 } } },
      },
      { type: "message", message: { role: "user" } },
    ];
    const { pi, ctx } = await load(ui, {
      sessionManager: {
        getSessionId: () => "nat-1",
        getSessionFile: () => "/tmp/nat-1.jsonl",
        getEntries: () => entries,
      },
    });
    const reply = async (cmd: object & { id: string }) => {
      holder.send(cmd);
      await until(() => holder.lines.some((l) => l.type === "response" && l.id === cmd.id));
      return holder.lines.find((l) => l.type === "response" && l.id === cmd.id);
    };
    expect(await reply({ type: "prompt", id: "1", message: "hi" })).toMatchObject({
      success: true,
      data: { disposition: "started" },
    });
    expect(pi.sendUserMessage).toHaveBeenCalledWith("hi");
    expect((await reply({ type: "prompt", id: "2", message: "/cmd" })).success).toBe(true);
    expect(pi.sendUserMessage).toHaveBeenLastCalledWith("/cmd");
    ctx.setIdle(false);
    expect((await reply({ type: "prompt", id: "3", message: "x" })).error).toContain(
      "Session is running",
    );
    expect(await reply({ type: "steer", id: "4", message: "s" })).toMatchObject({
      data: { disposition: "queued" },
    });
    expect(pi.sendUserMessage).toHaveBeenLastCalledWith("s", { deliverAs: "steer" });
    await until(() => holder.lines.some((l) => l.type === "queue_update"));
    expect(await reply({ type: "get_session_stats", id: "5" })).toMatchObject({
      data: { tokens: { total: 15 }, cost: 0.75 },
    });
    pi.commands = [
      { name: "p", description: "d", source: "prompt", sourceInfo: { path: "/x/p.md" } },
    ];
    expect(await reply({ type: "get_commands", id: "6c" })).toMatchObject({
      data: { commands: [{ name: "p", sourceInfo: { path: "/x/p.md" } }] },
    });
    expect(await reply({ type: "get_state", id: "6" })).toMatchObject({
      data: { sessionId: "nat-1", sessionFile: "/tmp/nat-1.jsonl", isStreaming: true },
    });
    expect((await reply({ type: "nope", id: "7" })).error).toBe("Unknown command: nope");
  });

  async function ask(cmd: object & { id: string }) {
    holder.send(cmd);
    await until(() => holder.lines.some((l) => l.type === "response" && l.id === cmd.id));
    return holder.lines.find((l) => l.type === "response" && l.id === cmd.id);
  }

  it("reports and sets the model and effort", async () => {
    const { ui } = fakeUi();
    const mock1 = { provider: "mock", id: "mock-1", name: "Mock 1", reasoning: false };
    const mock2 = { provider: "mock", id: "mock-2", reasoning: true, contextWindow: 10 };
    const { pi, ctx } = await load(ui, {
      model: mock1,
      scopedModels: [{ model: mock2 }],
      thinkingLevel: "off",
      modelRegistry: {
        getAvailable: () => [mock1, mock2],
        find: (p: string, id: string) =>
          [mock1, mock2].find((m) => m.provider === p && m.id === id),
      },
    });
    expect((await ask({ type: "get_state", id: "a" })).data.model.id).toBe("mock-1");
    expect((await ask({ type: "get_available_models", id: "b" })).data.models).toHaveLength(2);
    pi.setModel.mockImplementation(async (m: any) => {
      (ctx as any).model = m;
      return true;
    });
    expect(
      (await ask({ type: "set_model", id: "c", provider: "mock", modelId: "mock-2" })).data.id,
    ).toBe("mock-2");
    expect((await ask({ type: "set_model", id: "d", provider: "x", modelId: "y" })).error).toBe(
      "Model not found: x/y",
    );
    pi.setModel.mockResolvedValueOnce(false);
    expect(
      (await ask({ type: "set_model", id: "e", provider: "mock", modelId: "mock-1" })).error,
    ).toContain("No API key for");
    pi.emit("model_select", {}, null);
    await until(() => holder.lines.some((l) => l.type === "model_state"));
    expect(holder.lines.find((l) => l.type === "model_state").scoped).toEqual(["mock/mock-2"]);
    await ask({ type: "set_thinking_level", id: "f", level: "high" });
    expect(pi.setThinkingLevel).toHaveBeenCalledWith("high");
  });

  it("runs slash commands", async () => {
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui);
    pi.commands = [
      { name: "ext", source: "extension" },
      { name: "tpl", source: "prompt" },
    ];
    ctx.setIdle(false);
    expect((await ask({ type: "prompt", id: "1", message: "/ext a" })).data.disposition).toBe(
      "handled",
    );
    expect(pi.sendUserMessage).toHaveBeenLastCalledWith("/ext a", { expandPromptTemplates: true });
    expect((await ask({ type: "prompt", id: "2", message: "/tpl" })).error).toContain(
      "Session is running",
    );
    ctx.setIdle(true);
    expect((await ask({ type: "prompt", id: "3", message: "/tpl" })).data.disposition).toBe(
      "started",
    );
    expect(pi.sendUserMessage).toHaveBeenLastCalledWith("/tpl", { expandPromptTemplates: true });
  });

  it("compacts and reports context use", async () => {
    const { ui } = fakeUi();
    const compact = vi.fn();
    const { pi, ctx } = await load(ui, {
      compact,
      getContextUsage: () => ({ tokens: 5, contextWindow: 10, percent: 50 }),
    });
    ctx.setIdle(false);
    expect((await ask({ type: "compact", id: "1" })).error).toContain("Session is running");
    ctx.setIdle(true);
    await ask({ type: "compact", id: "2", customInstructions: "keep tests" });
    expect(compact.mock.calls[0][0].customInstructions).toBe("keep tests");
    pi.emit("session_before_compact", { reason: "manual" }, null);
    await until(() => holder.lines.some((l) => l.type === "compaction_start"));
    expect(holder.lines.find((l) => l.type === "compaction_start").reason).toBe("manual");
    expect(
      (await ask({ type: "get_session_stats", id: "3" })).data.contextUsage.contextWindow,
    ).toBe(10);
  });

  it("flushes entry_appended immediately when appendCustomEntry is called", async () => {
    const { ui } = fakeUi();
    const entries: any[] = [];
    const sessionManager = {
      getSessionId: () => "nat-1",
      getSessionFile: () => "/tmp/nat-1.jsonl",
      getEntries: () => entries,
      appendCustomEntry: (customType: string, data?: unknown) => {
        entries.push({ type: "custom", id: `e-${entries.length + 1}`, customType, data });
      },
    };
    await load(ui, { sessionManager });
    sessionManager.appendCustomEntry("next-prompt:offer", { version: 1, text: "ship it" });
    await until(() =>
      holder.lines.some(
        (l) => l.type === "entry_appended" && l.entry?.customType === "next-prompt:offer",
      ),
    );
    expect(
      holder.lines.find(
        (l) => l.type === "entry_appended" && l.entry?.customType === "next-prompt:offer",
      )?.entry?.data,
    ).toEqual({ version: 1, text: "ship it" });
  });

  const responses = (id: string) =>
    holder.lines.filter((l) => l.type === "response" && l.id === id);
  async function command(cmd: Record<string, unknown> & { id: string }) {
    const before = responses(cmd.id).length;
    holder.send(cmd);
    await until(() => responses(cmd.id).length > before);
    return responses(cmd.id).at(-1);
  }
  const runtime = () => holder.lines.find((l) => l.type === "extension_hello").runtimeId as string;
  const probe = (pi: any) => {
    const req: any = { version: 1 };
    pi.events.emit("pifi.remote-ui.v1", req);
    return req.ui;
  };
  const enable = (n: string) =>
    command({ type: "enable_portable_ui", id: n, runtimeId: runtime() });
  const spec = { version: 1, title: "Allow?", kind: "approval" };
  const portableRequests = () => holder.lines.filter((l) => l.type === "portable_ui_request");

  it("offers present only to the attachment that enabled portable dialogs", async () => {
    const { ui } = fakeUi();
    const { pi } = await load(ui);
    expect(holder.lines.find((l) => l.type === "extension_hello").portableUi).toBe(1);
    expect(probe(pi).present).toBeUndefined();
    expect(
      (await command({ type: "enable_portable_ui", id: "e0", runtimeId: "old" })).success,
    ).toBe(false);
    expect(probe(pi).present).toBeUndefined();
    expect((await enable("e1")).success).toBe(true);
    expect(probe(pi).present).toBeTypeOf("function");
    holder.send({ type: "control_attached" });
    await until(() => holder.lines.filter((l) => l.type === "extension_hello").length === 2);
    expect(probe(pi).present).toBeUndefined();
    await enable("e2");
    holder.send({ type: "control_detached" });
    await command({ type: "get_commands", id: "sync" });
    expect(probe(pi).present).toBeUndefined();
  });

  it("takes a typed answer once and repeats its receipt", async () => {
    const { ui } = fakeUi();
    const { pi } = await load(ui);
    await enable("e");
    const result = probe(pi).present(spec);
    await until(() => portableRequests().length === 1);
    const req = portableRequests()[0];
    expect(req).toMatchObject({ portable: spec, ack: 1, runtimeId: runtime() });
    const identity = { requestId: req.id, runtimeId: runtime(), attemptId: "a1" };
    const status = async () =>
      (await command({ type: "answer_status", id: "s", ...identity })).data;
    expect(await status()).toEqual({ status: "pending" });
    // A legacy value body and a malformed typed answer leave it pending.
    holder.send({ type: "extension_ui_response", id: req.id, value: "yes" });
    const bad = await command({ type: "answer_ui", id: "a", ...identity, answer: { value: "y" } });
    expect(bad.success).toBe(false);
    const stale = await command({
      type: "answer_ui",
      id: "b",
      ...identity,
      runtimeId: "old",
      answer: { kind: "action", actionId: "allow" },
    });
    expect(stale.data).toEqual({ status: "closed", by: "pi" });
    const answer = { kind: "action", actionId: "allow" };
    expect((await command({ type: "answer_ui", id: "c", ...identity, answer })).data).toEqual({
      status: "accepted",
    });
    expect(await result).toEqual(answer);
    expect((await command({ type: "answer_ui", id: "d", ...identity, answer })).data).toEqual({
      status: "accepted",
    });
    expect(await status()).toEqual({ status: "accepted" });
    const other = { ...identity, attemptId: "a2" };
    expect((await command({ type: "answer_ui", id: "f", ...other, answer })).data).toEqual({
      status: "closed",
      by: "host",
    });
    expect(
      (await command({ type: "answer_status", id: "g", ...identity, attemptId: "a3" })).data,
    ).toEqual({ status: "closed", by: "host" });
  });

  it("maps cancel, aborts and unserializable declarations without consent", async () => {
    const { ui } = fakeUi();
    const { pi } = await load(ui);
    await enable("e");
    const remote = probe(pi);
    const first = remote.present(spec);
    await until(() => portableRequests().length === 1);
    holder.send({ type: "extension_ui_response", id: portableRequests()[0].id, cancelled: true });
    expect(await first).toEqual({ kind: "cancel" });
    const ac = new AbortController();
    const second = remote.present(spec, { signal: ac.signal });
    await until(() => portableRequests().length === 2);
    ac.abort("terminal");
    expect(await second).toEqual({ kind: "cancel" });
    await until(() => holder.lines.some((l) => l.type === "extension_ui_closed"));
    const circular: any = { ...spec };
    circular.self = circular;
    await expect(remote.present(circular)).rejects.toThrow();
    expect(portableRequests()).toHaveLength(2);
  });

  it("acknowledges standard dialogs and reports the terminal as the winner", async () => {
    const { ui, calls } = fakeUi();
    await load(ui);
    const result = ui.confirm("Sure?", "Really");
    const requests = () => holder.lines.filter((l) => l.type === "extension_ui_request");
    await until(() => requests().length === 1 && calls.length === 1);
    const req = requests()[0];
    expect(req).toMatchObject({ ack: 1, runtimeId: runtime() });
    const identity = { requestId: req.id, runtimeId: runtime(), attemptId: "a" };
    const wrong = await command({
      type: "answer_ui",
      id: "a",
      ...identity,
      answer: { value: "y" },
    });
    expect(wrong.success).toBe(false);
    calls[0]!.resolve(true);
    expect(await result).toBe(true);
    const late = await command({
      type: "answer_ui",
      id: "b",
      ...identity,
      answer: { confirmed: false },
    });
    expect(late.data).toEqual({ status: "closed", by: "terminal" });
    const next = ui.input("Name?");
    await until(() => requests().length === 2);
    const second = { requestId: requests()[1].id, runtimeId: runtime(), attemptId: "b" };
    const ok = await command({ type: "answer_ui", id: "c", ...second, answer: { value: "n" } });
    expect(ok.data).toEqual({ status: "accepted" });
    expect(await next).toBe("n");
  });

  it("gives a device code only to a private read of the pending request", async () => {
    const { ui } = fakeUi();
    const { pi } = await load(ui);
    await enable("e");
    const device = {
      verificationUri: "https://example.com/device",
      userCode: "ABCD-EFGH",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    let current: unknown = device;
    void probe(pi).present(spec, { getDevicePrompt: () => current });
    await until(() => portableRequests().length === 1);
    const req = portableRequests()[0];
    expect(JSON.stringify(req)).not.toContain("ABCD");
    const read = async (runtimeId = runtime()) =>
      (await command({ type: "read_device_prompt", id: "p", requestId: req.id, runtimeId })).data
        .prompt;
    expect(await read()).toEqual(device);
    expect(await read("old")).toBeNull();
    current = { ...device, verificationUri: "http://example.com/device" };
    expect(await read()).toBeNull();
    current = { ...device, expiresAt: new Date(0).toISOString() };
    expect(await read()).toBeNull();
    current = device;
    holder.send({ type: "extension_ui_response", id: req.id, cancelled: true });
    expect(await read()).toBeNull();
  });

  it("rejects, never queues, answers before the session has started", async () => {
    pifiTerminal(fakePi());
    await until(() => holder.lines.some((l) => l.role === "extension"));
    for (const [id, type] of ["enable_portable_ui", "answer_ui", "answer_status"].entries()) {
      const reply = await command({ type, id: `n${id}` });
      expect(reply).toMatchObject({ success: false, error: "Session is not ready" });
    }
  });

  it("tags each assistant message's events with one id, new for every message", async () => {
    const { ui } = fakeUi();
    const { pi, ctx } = await load(ui);
    const assistant = { role: "assistant", content: [] };
    for (let i = 0; i < 2; i++) {
      pi.emit("message_start", { message: assistant }, ctx);
      pi.emit(
        "message_update",
        { message: assistant, assistantMessageEvent: { type: "text_delta", delta: "same" } },
        ctx,
      );
      pi.emit("message_start", { message: { role: "toolResult", content: [] } }, ctx);
      pi.emit("message_end", { message: assistant }, ctx);
    }
    const ends = () => holder.lines.filter((l) => l.type === "message_end");
    await until(() => ends().length === 2);
    const tagged = holder.lines.filter((l) => l.pifiMessageId);
    expect(tagged.map((l) => l.type)).toEqual([
      "message_start",
      "message_update",
      "message_end",
      "message_start",
      "message_update",
      "message_end",
    ]);
    const ids = tagged.map((l) => l.pifiMessageId);
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(new Set(ids).size).toBe(2);
  });

  it("sums usage like Pi", () => {
    expect(
      sessionTotals([
        { type: "usage", usage: { totalTokens: 1, cost: { total: 1 } } },
        { type: "compaction", usage: { totalTokens: 2, cost: { total: 2 } } },
      ]),
    ).toEqual({ tokens: 3, cost: 3 });
  });
});
