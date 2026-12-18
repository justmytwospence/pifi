import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { PROGRAM_STATUS_QUERY, programStatusSequence } from "@pifi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { resumeClearReport, resumeReport } from "../src/program-resume.js";
import {
  findDetach,
  type RawTerminalOptions,
  runRawTerminal,
  TERMINAL_RESET,
  terminalWsUrl,
} from "../src/raw-terminal.js";

let wss: WebSocketServer | null = null;
afterEach(async () => {
  for (const client of wss?.clients ?? []) client.terminate();
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  wss = null;
});

function fakeTty() {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    raw: false,
    setRawMode(v: boolean) {
      stdin.raw = v;
      return stdin;
    },
  });
  const chunks: Buffer[] = [];
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
  stdout.on("data", (c: Buffer) => chunks.push(c));
  return {
    stdin: stdin as unknown as NodeJS.ReadStream & { raw: boolean },
    stdout: stdout as unknown as NodeJS.WriteStream,
    written: () => Buffer.concat(chunks).toString("utf8"),
    chunks,
  };
}

async function server() {
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss!.once("listening", () => r()));
  return `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
}

describe("terminalWsUrl", () => {
  it("maps http(s) and keeps path prefixes", () => {
    expect(terminalWsUrl("http://h:7400", "ses_1", 80, 24)).toBe(
      "ws://h:7400/ws/terminal/ses_1?cols=80&rows=24&status=1",
    );
    expect(terminalWsUrl("https://x.example.com/sy/", "a b", 120, 40)).toBe(
      "wss://x.example.com/sy/ws/terminal/a%20b?cols=120&rows=40&status=1",
    );
  });
});

describe("terminalWsUrl viewer", () => {
  it("puts the viewer in the URL", () => {
    const viewer = { clientId: "tmux:main@mac", paneId: "%3", machine: "mac", auto: false };
    const url = new URL(terminalWsUrl("http://h:7400", "ses_1", 80, 24, viewer));
    expect(url.searchParams.get("cols")).toBe("80");
    expect(
      JSON.parse(Buffer.from(url.searchParams.get("viewer")!, "base64url").toString()),
    ).toEqual(viewer);
  });
});

describe("runRawTerminal", () => {
  it("sends keystrokes, writes output, and detaches on Ctrl+]", async () => {
    const url = await server();
    const received: any[] = [];
    let auth: string | undefined;
    let path: string | undefined;
    wss!.on("connection", (ws, req) => {
      auth = req.headers.authorization;
      path = req.url;
      ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
      ws.send(JSON.stringify({ t: "out", d: Buffer.from("pi screen").toString("base64") }));
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: url,
      credential: "tok",
      sessionId: "ses_1",
      stdin: tty.stdin,
      stdout: tty.stdout,
    });
    while (!tty.written().includes("pi screen")) await new Promise((r) => setTimeout(r, 10));
    expect(tty.stdin.raw).toBe(true);
    tty.stdin.write("ab");
    while (received.length === 0) await new Promise((r) => setTimeout(r, 10));
    expect(received[0]).toEqual({ t: "in", d: Buffer.from("ab").toString("base64") });
    tty.stdin.write(Buffer.from([0x1d]));
    expect(await done).toEqual({ reason: "detached" });
    expect(tty.stdin.raw).toBe(false);
    expect(tty.written()).toContain(TERMINAL_RESET);
    expect(auth).toBe("Bearer tok");
    expect(path).toBe("/ws/terminal/ses_1?cols=100&rows=30&status=1");
  });

  async function attached() {
    const url = await server();
    const received: string[] = [];
    wss!.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.t === "in") received.push(Buffer.from(msg.d, "base64").toString("latin1"));
      });
      ws.send(JSON.stringify({ t: "out", d: Buffer.from("pi screen").toString("base64") }));
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: url,
      credential: "tok",
      sessionId: "ses_1",
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
    });
    while (!tty.written().includes("pi screen")) await new Promise((r) => setTimeout(r, 10));
    return { tty, done, received };
  }

  it("detaches on the kitty-protocol Ctrl+]", async () => {
    for (const key of ["\x1b[93;5u", "\x1b[93;5:1u", "\x1b[93;5:2u"]) {
      const a = await attached();
      a.tty.stdin.write(`ab${key}cd`);
      expect(await a.done).toEqual({ reason: "detached" });
      await vi.waitFor(() => expect(a.received.join("")).toBe("ab"));
      for (const client of wss?.clients ?? []) client.terminate();
      await new Promise<void>((r) => wss!.close(() => r()));
      wss = null;
    }
    expect(findDetach(Buffer.from("x\x1b[93;5u"))).toEqual({ at: 1, length: 7 });
    expect(findDetach(Buffer.from("\x1d\x1b[93;5u"))).toEqual({ at: 0, length: 1 });
    expect(findDetach(Buffer.from("\x1b[93;6u\x1b[39;5u"))).toBeNull();
  });

  it("detaches on the modifyOtherKeys Ctrl+]", async () => {
    const a = await attached();
    a.tty.stdin.write("q\x1b[27;5;93~");
    expect(await a.done).toEqual({ reason: "detached" });
    await vi.waitFor(() => expect(a.received.join("")).toBe("q"));
    expect(findDetach(Buffer.from("\x1b[27;5;13~"))).toBeNull();
  });

  it("drops the key-release event", async () => {
    const a = await attached();
    a.tty.stdin.write("a\x1b[93;5:3ub");
    while (a.received.join("") !== "ab") await new Promise((r) => setTimeout(r, 10));
    // Other keys' releases still reach Pi.
    a.tty.stdin.write("\x1b[97;5:3u");
    while (a.received.length < 2) await new Promise((r) => setTimeout(r, 10));
    expect(a.received[1]).toBe("\x1b[97;5:3u");
    a.tty.stdin.write(Buffer.from([0x1d]));
    expect(await a.done).toEqual({ reason: "detached" });
  });

  it("discards input after websocket open until terminal output arrives", async () => {
    const url = await server();
    let socket!: WebSocket;
    const received: string[] = [];
    wss!.on("connection", (ws) => {
      socket = ws;
      ws.on("message", (raw) => received.push(raw.toString()));
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: url,
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
    });
    await vi.waitFor(() => expect(socket).toBeDefined());
    tty.stdin.write("discard");
    socket.send(JSON.stringify({ t: "status", status: { state: "idle" } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([]);
    socket.send(JSON.stringify({ t: "out", d: Buffer.from("screen").toString("base64") }));
    await vi.waitFor(() => expect(tty.written()).toContain("screen"));
    tty.stdin.write("keep");
    await vi.waitFor(() =>
      expect(received).toEqual([
        JSON.stringify({ t: "in", d: Buffer.from("keep").toString("base64") }),
      ]),
    );
    tty.stdin.write(Buffer.from([0x1d]));
    expect(await done).toEqual({ reason: "detached" });
  });

  it.each(["Pi exited", "Host disconnected"])(
    "does not retry an untyped close: %s",
    async (reason) => {
      const url = await server();
      wss!.on("connection", (ws) => ws.send(JSON.stringify({ t: "closed", reason })));
      const tty = fakeTty();
      const result = await runRawTerminal({
        coordinatorUrl: url,
        credential: null,
        sessionId: "s",
        stdin: tty.stdin,
        stdout: tty.stdout,
      });
      expect(result).toEqual({ reason: "closed", message: reason });
    },
  );

  it("reattaches after transport loss without replaying offline input", async () => {
    const url = await server();
    const sockets: import("ws").WebSocket[] = [];
    const received: string[] = [];
    const paths: string[] = [];
    wss!.on("connection", (ws, req) => {
      sockets.push(ws);
      paths.push(req.url!);
      ws.on("message", (data) => received.push(data.toString()));
      ws.send(
        JSON.stringify({ t: "out", d: Buffer.from(`screen${sockets.length}`).toString("base64") }),
      );
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: url,
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
      reconnectDelayMs: () => 100,
    });
    await vi.waitFor(() => expect(tty.written()).toContain("screen1"));
    sockets[0].terminate();
    await vi.waitFor(() => expect(tty.written()).toContain("Reconnecting to session"));
    tty.stdin.write("discard me");
    tty.stdout.columns = 123;
    await vi.waitFor(() => expect(tty.written()).toContain("screen2"));
    expect(paths[1]).toContain("cols=123");
    expect(received).toEqual([]);
    expect(tty.written().split("Reconnecting to session")).toHaveLength(2);
    tty.stdin.write(Buffer.from([0x1d]));
    expect(await done).toEqual({ reason: "detached" });
    expect(tty.written().split(TERMINAL_RESET)).toHaveLength(2);
  });

  it("retries host-unreachable frames but stops on a classified terminal refusal", async () => {
    const url = await server();
    let connections = 0;
    wss!.on("connection", (ws) => {
      connections++;
      ws.send(
        JSON.stringify(
          connections === 1
            ? { t: "closed", code: "host_unreachable", reason: "offline" }
            : { t: "closed", code: "forbidden", reason: "revoked" },
        ),
      );
    });
    const tty = fakeTty();
    const result = await runRawTerminal({
      coordinatorUrl: url,
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
      reconnectDelayMs: () => 1,
    });
    expect(result).toEqual({ reason: "closed", message: "revoked" });
    expect(connections).toBe(2);
  });

  it("detaches during initial connection failure", async () => {
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: "http://127.0.0.1:1",
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
      reconnectDelayMs: () => 1000,
    });
    await vi.waitFor(() => expect(tty.written()).toContain("Reconnecting to session"));
    tty.stdin.write(Buffer.from([0x1d]));
    expect(await done).toEqual({ reason: "detached" });
  });

  it("refuses a stdin that is not a terminal", async () => {
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    await expect(
      runRawTerminal({ coordinatorUrl: "http://x", credential: null, sessionId: "s", stdin }),
    ).rejects.toThrow("interactive terminal");
  });
});

describe("runRawTerminal recovery", () => {
  class Socket extends EventEmitter {
    readyState: number = WebSocket.CONNECTING;
    close = vi.fn();
    send = vi.fn();

    open() {
      this.readyState = WebSocket.OPEN;
      this.emit("open");
    }

    message(msg: unknown) {
      this.emit("message", Buffer.from(JSON.stringify(msg)));
    }

    out(data: string) {
      this.message({ t: "out", d: Buffer.from(data).toString("base64") });
    }
  }

  function attach(opts: Partial<RawTerminalOptions> = {}, failFirst = false) {
    vi.useFakeTimers();
    const tty = fakeTty();
    const sockets: Socket[] = [];
    const construct = vi.fn();
    class Impl extends Socket {
      constructor() {
        super();
        construct();
        if (failFirst && construct.mock.calls.length === 1) throw new Error("constructor failed");
        sockets.push(this);
      }
    }
    const delay = vi.fn((_attempt: number) => 20);
    const done = runRawTerminal({
      coordinatorUrl: "http://coordinator.test",
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
      WebSocketImpl: Impl as unknown as typeof WebSocket,
      env: { PIFI_PROGRAM_STATUS: "0" },
      reconnectDelayMs: delay,
      connectTimeoutMs: 100,
      ...opts,
    });
    const detach = () => {
      tty.stdin.write(Buffer.from([0x1d]));
      return done;
    };
    return { tty, sockets, construct, delay, detach };
  }

  afterEach(() => vi.useRealTimers());

  it("retries a synchronous socket constructor failure in the same raw terminal", async () => {
    const a = attach({}, true);
    expect(a.construct).toHaveBeenCalledTimes(1);
    expect(a.sockets).toHaveLength(0);
    expect(a.tty.stdin.raw).toBe(true);
    expect(a.tty.written()).toContain("Reconnecting to session");
    vi.advanceTimersByTime(20);
    expect(a.construct).toHaveBeenCalledTimes(2);
    a.sockets[0].open();
    a.sockets[0].out("screen");
    expect(a.tty.written()).toContain("\r\x1b[2Kscreen");
    expect(await a.detach()).toEqual({ reason: "detached" });
    expect(a.tty.stdin.raw).toBe(false);
  });

  it("abandons a stalled handshake and cancels pending retries on detach", async () => {
    const a = attach();
    const [first] = a.sockets;
    vi.advanceTimersByTime(99);
    expect(first.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(a.delay.mock.calls).toEqual([[0]]);
    first.open();
    first.out("stale");
    expect(a.tty.written()).not.toContain("stale");
    vi.advanceTimersByTime(20);
    expect(a.sockets).toHaveLength(2);
    vi.advanceTimersByTime(100);
    expect(a.sockets[1].close).toHaveBeenCalledTimes(1);
    expect(a.delay.mock.calls).toEqual([[0], [1]]);
    expect(await a.detach()).toEqual({ reason: "detached" });
    vi.advanceTimersByTime(1000);
    expect(a.sockets).toHaveLength(2);
  });

  it("retries an open socket if the holder never sends initial output", async () => {
    const a = attach({ attachTimeoutMs: 200 });
    const [first] = a.sockets;
    vi.advanceTimersByTime(99);
    first.open();
    vi.advanceTimersByTime(199);
    first.message({ t: "status", status: { state: "idle" } });
    a.tty.stdin.write("offline");
    expect(first.send).not.toHaveBeenCalled();
    expect(first.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first.close).toHaveBeenCalledOnce();
    expect(a.delay.mock.calls).toEqual([[0]]);
    first.out("stale");
    expect(a.tty.written()).not.toContain("stale");

    vi.advanceTimersByTime(20);
    const second = a.sockets[1];
    second.open();
    // Even an empty screen is a valid attachment. A quiet attached terminal is not timed out.
    second.out("");
    vi.advanceTimersByTime(1000);
    expect(second.close).not.toHaveBeenCalled();
    expect(a.sockets).toHaveLength(2);
    a.tty.stdin.write("live");
    expect(second.send.mock.calls).toEqual([[JSON.stringify({ t: "in", d: "bGl2ZQ==" })]]);
    expect(await a.detach()).toEqual({ reason: "detached" });
  });

  it.each(["error", "close"] as const)(
    "ignores a racing socket failure after %s",
    async (event) => {
      const a = attach();
      const [first] = a.sockets;
      first.open();
      first.out("first");
      first.emit(event, new Error("transport lost"));
      first.emit(event === "error" ? "close" : "error", new Error("same failure"));
      expect(first.close).toHaveBeenCalledTimes(1);
      expect(a.delay.mock.calls).toEqual([[0]]);
      vi.advanceTimersByTime(20);
      expect(a.sockets).toHaveLength(2);
      const second = a.sockets[1];
      second.open();
      second.out("second");
      first.emit("close");
      first.emit("error", new Error("late error from the old socket"));
      first.message({ t: "closed", reason: "stale" });
      vi.advanceTimersByTime(1000);
      expect(a.sockets).toHaveLength(2);
      expect(second.close).not.toHaveBeenCalled();
      expect(a.tty.written().split("Reconnecting to session")).toHaveLength(2);
      expect(await a.detach()).toEqual({ reason: "detached" });
    },
  );

  const token = "abcdefghijklmnopqrstuv_-12";
  const resume = { argv: ["pifi", "tui", "s"], cwd: "/tmp" };
  const time = 1_795_543_200;
  const stamp = { pid: process.pid, time };

  it("clears status across recovery without clearing or re-registering resume", async () => {
    const a = attach({
      env: { PIFI_PROGRAM_STATUS: "1", OSC7577_TOKEN: token },
      resume,
      now: () => time * 1000,
    });
    const [first] = a.sockets;
    const status = { state: "idle" } as const;
    const report = programStatusSequence(status);
    const clear = programStatusSequence({ state: "clear" });
    const registration = resumeReport({ ...stamp, ...resume }, token);
    first.open();
    first.out("first");
    first.message({ t: "status", status });
    first.out("\x1b]0;partial");
    first.emit("close");
    const offline = `${registration}first${report}\x1b]0;partial\x18${clear}\r\nReconnecting to session… (Ctrl+] to detach)`;
    expect(a.tty.written()).toBe(offline);
    vi.advanceTimersByTime(20);
    const second = a.sockets[1];
    second.open();
    second.message({ t: "status", status });
    expect(a.tty.written()).toBe(offline);
    second.out("\x1b[0");
    const repaint = `${offline}\r\x1b[2K\x1b[0`;
    expect(a.tty.written()).toBe(repaint);
    second.out("msecond");
    expect(a.tty.written()).toBe(`${repaint}msecond${report}`);
    expect(await a.detach()).toEqual({ reason: "detached" });
    expect(a.tty.written()).toBe(
      `${repaint}msecond${report}${clear}${resumeClearReport(stamp, token)}${TERMINAL_RESET}\r\n`,
    );
  });

  it("hands every status frame to onStatus, whether or not the terminal shows status", async () => {
    const seen: unknown[] = [];
    const a = attach({ env: { PIFI_PROGRAM_STATUS: "0" }, onStatus: (s) => seen.push(s) });
    const [first] = a.sockets;
    first.open();
    first.out("x");
    first.message({ t: "status", status: { state: "working", msg: "Thinking" } });
    first.message({ t: "status", status: null });
    expect(seen).toEqual([{ state: "working", msg: "Thinking" }, null]);
    expect(a.tty.written()).not.toContain("\x1b]7501;");
    expect(await a.detach()).toEqual({ reason: "detached" });
  });

  it("does not clear a resume registration if detached before opening a socket", async () => {
    const a = attach({ env: { OSC7577_TOKEN: token }, resume });
    vi.advanceTimersByTime(100);
    expect(await a.detach()).toEqual({ reason: "detached" });
    expect(a.tty.written()).not.toContain("\x1b]7577;");
    expect(a.tty.written()).toContain(TERMINAL_RESET);
  });

  it("discards input until output on every connection and permits detaching while waiting", async () => {
    const a = attach({ env: {}, probeTimeoutMs: 100, attachTimeoutMs: 200 });
    const first = a.sockets[0];
    first.open();
    a.tty.stdin.write("before\x1b[?");
    first.out("first");
    a.tty.stdin.write("62;22cafter");
    expect(first.send.mock.calls).toEqual([
      [JSON.stringify({ t: "in", d: Buffer.from("after").toString("base64") })],
    ]);
    first.emit("close");
    vi.advanceTimersByTime(20);
    const second = a.sockets[1];
    second.open();
    a.tty.stdin.write("discard");
    expect(second.send).not.toHaveBeenCalled();
    expect(await a.detach()).toEqual({ reason: "detached" });
    expect(second.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(a.sockets).toHaveLength(2);
    expect(a.delay.mock.calls).toEqual([[0]]);
    expect(second.send).not.toHaveBeenCalled();
  });

  it("reprobes status after reconnect when the initial probe has expired", async () => {
    const a = attach({ env: {}, probeTimeoutMs: 50 });
    const [first] = a.sockets;
    first.open();
    first.out("first");
    vi.advanceTimersByTime(50); // No terminal response to the initial query.
    first.emit("close");
    vi.advanceTimersByTime(20);
    const second = a.sockets[1];
    second.open();
    expect(a.tty.written().split(`${PROGRAM_STATUS_QUERY}\x1b[c`)).toHaveLength(3);
    const status = { state: "idle" } as const;
    const report = programStatusSequence(status);
    second.message({ t: "status", status });
    a.tty.stdin.write("\x1b]7501;?\x1b\\\x1b[?62;22cx");
    expect(a.tty.written()).not.toContain(report);
    expect(second.send).not.toHaveBeenCalled();
    second.out("second");
    expect(a.tty.written()).toContain(`second${report}`);
    a.tty.stdin.write("x");
    expect(second.send.mock.calls).toEqual([[JSON.stringify({ t: "in", d: "eA==" })]]);
    expect(await a.detach()).toEqual({ reason: "detached" });
  });

  it("does not forward a partial probe candidate from a previous socket", async () => {
    const a = attach({ env: {}, probeTimeoutMs: 100 });
    const [first] = a.sockets;
    first.open();
    first.out("first");
    a.tty.stdin.write("\x1b[?62;");
    expect(first.send).not.toHaveBeenCalled();
    first.emit("close");
    vi.advanceTimersByTime(20);
    const second = a.sockets[1];
    second.open();
    second.out("second");
    vi.advanceTimersByTime(80);
    expect(second.send).not.toHaveBeenCalled();
    a.tty.stdin.write("x");
    expect(second.send.mock.calls).toEqual([[JSON.stringify({ t: "in", d: "eA==" })]]);
    expect(await a.detach()).toEqual({ reason: "detached" });
  });
});

describe("runRawTerminal program status and resume", () => {
  const tick = () => new Promise((r) => setTimeout(r, 10));
  const blocked = { state: "blocked", kind: "auth", app: "pi", msg: "Sign in" } as const;

  async function attach(env: NodeJS.ProcessEnv, extra: Record<string, unknown> = {}) {
    const url = await server();
    const received: any[] = [];
    let socket: any;
    wss!.on("connection", (ws) => {
      socket = ws;
      ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      coordinatorUrl: url,
      credential: null,
      sessionId: "ses_1",
      stdin: tty.stdin,
      stdout: tty.stdout,
      env,
      ...extra,
    });
    while (!socket || !tty.stdin.raw) await tick();
    socket.send(JSON.stringify({ t: "out", d: "" }));
    await tick();
    const status = (s: unknown) => socket.send(JSON.stringify({ t: "status", status: s }));
    const out = (data: string | Buffer) =>
      socket.send(JSON.stringify({ t: "out", d: Buffer.from(data).toString("base64") }));
    const keys = () => Buffer.concat(received.map((msg) => Buffer.from(msg.d, "base64")));
    return { tty, done, received, status, out, keys };
  }

  it("reports status once the terminal answers the query, and hides the answer from Pi", async () => {
    const a = await attach({});
    expect(a.tty.written()).toContain(`${PROGRAM_STATUS_QUERY}\x1b[c`);
    a.status(blocked);
    await tick();
    expect(a.tty.written()).not.toContain(programStatusSequence(blocked));
    a.tty.stdin.write("\x1b]7501;?\x1b\\x\x1b[?62;22c");
    while (!a.tty.written().includes(programStatusSequence(blocked))) await tick();
    while (a.received.length === 0) await tick();
    expect(a.received).toEqual([{ t: "in", d: Buffer.from("x").toString("base64") }]);
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
    expect(a.tty.written()).toContain(programStatusSequence({ state: "clear" }));
  });

  it("holds split replies and consumes delayed DA1 after enabling status", async () => {
    const a = await attach({});
    a.tty.stdin.write("a\x1b]75");
    await vi.waitFor(() => expect(a.keys().toString()).toBe("a"));
    a.tty.stdin.write("01;?\x1b");
    a.tty.stdin.write("\\é\x1b[?62;");
    a.status(blocked);
    await vi.waitFor(() => expect(a.tty.written()).toContain(programStatusSequence(blocked)));
    await vi.waitFor(() => expect(a.keys().toString()).toBe("aé"));
    a.tty.stdin.write("22cb\x1b[?62;22cz"); // Not outstanding after the first DA1.
    await vi.waitFor(() => expect(a.keys().toString()).toBe("aéb\x1b[?62;22cz"));
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
  });

  it("reports nothing when device attributes answer first, but consumes the later OSC reply", async () => {
    const a = await attach({});
    a.tty.stdin.write("\x1b[?62;22c\x1b]7501;?\x07x");
    a.status(blocked);
    a.out("end");
    await vi.waitFor(() => expect(a.tty.written()).toContain("end"));
    expect(a.tty.written()).not.toContain("state=blocked");
    await vi.waitFor(() => expect(a.keys().toString()).toBe("x"));
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
  });

  it("passes nonmatches byte for byte, bounds candidates and flushes a partial reply at timeout", async () => {
    const a = await attach({}, { probeTimeoutMs: 300 });
    const nonmatch = Buffer.from([0x61, 0x1b, 0x5b, 0x41, 0xff]);
    a.tty.stdin.write(nonmatch);
    const oversized = Buffer.from(`\x1b]7501;?${"a".repeat(4096)}`);
    a.tty.stdin.write(oversized);
    a.tty.stdin.write("\x1b[?62;");
    const beforeDeadline = Buffer.concat([nonmatch, oversized]);
    await vi.waitFor(() => expect(a.keys()).toEqual(beforeDeadline), { interval: 5 });
    await vi.waitFor(() =>
      expect(a.keys()).toEqual(Buffer.concat([beforeDeadline, Buffer.from("\x1b[?62;")])),
    );
    a.tty.stdin.write("\x1b]7501;?\x07x");
    await vi.waitFor(() => expect(a.keys().subarray(-10).toString()).toBe("\x1b]7501;?\x07x"));
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
  });

  it.each([
    ["ESC intermediate", Buffer.from("\x1b("), Buffer.from("B")],
    ["CSI", Buffer.from("\x1b[?100"), Buffer.from("0h")],
    ["OSC BEL", Buffer.from("\x1b]0;name"), Buffer.from("\x07")],
    ["OSC split ST", Buffer.from("\x1b]0;name\x1b"), Buffer.from("\\")],
    ["DCS", Buffer.from("\x1bPqstring\x07"), Buffer.from("\x1b\\")],
    ["SOS", Buffer.from("\x1bXstring"), Buffer.from("\x18")],
    ["PM", Buffer.from("\x1b^string"), Buffer.from("\x1a")],
    ["APC", Buffer.from("\x1b_string"), Buffer.from("\xc2\x9c", "latin1")],
    ["UTF-8", Buffer.from([0xf0, 0x9f]), Buffer.from([0x98, 0x8a])],
  ])("writes only the newest status after split %s completes", async (_name, start, end) => {
    const a = await attach({ PIFI_PROGRAM_STATUS: "1" });
    const ready = { state: "idle" } as const;
    a.out(start);
    a.status(blocked);
    a.status(ready);
    a.out(end);
    a.status(ready);
    a.out("end");
    await vi.waitFor(() => expect(a.tty.written()).toContain("end"));
    expect(a.tty.chunks).toEqual([
      start,
      end,
      Buffer.from(programStatusSequence(ready)),
      Buffer.from("end"),
    ]);
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
  });

  it("cancels an unfinished control string before clearing status and resetting on detach", async () => {
    const a = await attach({ PIFI_PROGRAM_STATUS: "1" });
    a.status(blocked);
    const partial = "\x1bPqstring";
    a.out(partial);
    await vi.waitFor(() => expect(a.tty.written()).toContain(partial));
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
    expect(a.tty.written()).toBe(
      `${programStatusSequence(blocked)}${partial}\x18${programStatusSequence({ state: "clear" })}${TERMINAL_RESET}\r\n`,
    );
  });

  it("follows PIFI_PROGRAM_STATUS without asking", async () => {
    const on = await attach({ PIFI_PROGRAM_STATUS: "1" });
    expect(on.tty.written()).not.toContain(PROGRAM_STATUS_QUERY);
    on.tty.stdin.write("\x1b[?62;22c");
    await vi.waitFor(() => expect(on.keys().toString()).toBe("\x1b[?62;22c"));
    on.status(blocked);
    while (!on.tty.written().includes(programStatusSequence(blocked))) await tick();
    on.tty.stdin.write(Buffer.from([0x1d]));
    await on.done;
    await new Promise<void>((r) => wss!.close(() => r()));
    wss = null;
    const off = await attach({ PIFI_PROGRAM_STATUS: "0" });
    expect(off.tty.written()).not.toContain(PROGRAM_STATUS_QUERY);
    off.tty.stdin.write("\x1b]7501;?\x07");
    await vi.waitFor(() => expect(off.keys().toString()).toBe("\x1b]7501;?\x07"));
    off.status(blocked);
    await tick();
    expect(off.tty.written()).not.toContain("state=blocked");
    off.tty.stdin.write(Buffer.from([0x1d]));
    await off.done;
  });

  it("registers itself for OSC 7577 resume and clears it on leaving", async () => {
    const token = "abcdefghijklmnopqrstuv_-12";
    const a = await attach(
      { PIFI_PROGRAM_STATUS: "0", OSC7577_TOKEN: token },
      { resume: { argv: ["pifi", "tui", "ses_1"], cwd: "/tmp" }, now: () => 1_795_543_200_000 },
    );
    const b64 = (s: string) => Buffer.from(s).toString("base64");
    const body = `pid=${process.pid}:time=1795543200:argv=${["pifi", "tui", "ses_1"].map(b64).join(",")}:cwd=${b64("/tmp")}`;
    const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
    expect(a.tty.written()).toContain(`\x1b]7577;${body}:mac=${mac}\x1b\\`);
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
    const clear = `pid=${process.pid}:time=1795543200:clear=1`;
    const clearMac = createHash("sha256").update(`${clear}:${token}`).digest("hex");
    expect(a.tty.written()).toContain(`\x1b]7577;${clear}:mac=${clearMac}\x1b\\`);
  });

  it("does not report resume without a token", async () => {
    const a = await attach(
      { PIFI_PROGRAM_STATUS: "0" },
      { resume: { argv: ["pifi", "tui", "ses_1"], cwd: "/tmp" } },
    );
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
    expect(a.tty.written()).not.toContain("7577");
  });
});
