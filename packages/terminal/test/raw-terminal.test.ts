import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { PROGRAM_STATUS_QUERY, programStatusSequence } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { runRawTerminal, TERMINAL_RESET, terminalWsUrl } from "../src/raw-terminal.js";

let wss: WebSocketServer | null = null;
afterEach(async () => {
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
  let written = "";
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
  stdout.on("data", (c: Buffer) => {
    written += c.toString("utf8");
  });
  return {
    stdin: stdin as unknown as NodeJS.ReadStream & { raw: boolean },
    stdout: stdout as unknown as NodeJS.WriteStream,
    written: () => written,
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

  it("returns the reason when the server closes the terminal", async () => {
    const url = await server();
    wss!.on("connection", (ws) => ws.send(JSON.stringify({ t: "closed", reason: "Pi exited" })));
    const tty = fakeTty();
    const result = await runRawTerminal({
      coordinatorUrl: url,
      credential: null,
      sessionId: "s",
      stdin: tty.stdin,
      stdout: tty.stdout,
    });
    expect(result).toEqual({ reason: "closed", message: "Pi exited" });
  });

  it("refuses a stdin that is not a terminal", async () => {
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    await expect(
      runRawTerminal({ coordinatorUrl: "http://x", credential: null, sessionId: "s", stdin }),
    ).rejects.toThrow("interactive terminal");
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
    const status = (s: unknown) => socket.send(JSON.stringify({ t: "status", status: s }));
    return { tty, done, received, status };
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

  it("reports nothing when device attributes answer first", async () => {
    const a = await attach({});
    a.tty.stdin.write("\x1b[?62;22c");
    await tick();
    a.status(blocked);
    await tick();
    expect(a.tty.written()).not.toContain("state=blocked");
    a.tty.stdin.write(Buffer.from([0x1d]));
    await a.done;
    expect(a.received).toEqual([]);
  });

  it("follows PIFI_PROGRAM_STATUS without asking", async () => {
    const on = await attach({ PIFI_PROGRAM_STATUS: "1" });
    expect(on.tty.written()).not.toContain(PROGRAM_STATUS_QUERY);
    on.status(blocked);
    while (!on.tty.written().includes(programStatusSequence(blocked))) await tick();
    on.tty.stdin.write(Buffer.from([0x1d]));
    await on.done;
    await new Promise<void>((r) => wss!.close(() => r()));
    wss = null;
    const off = await attach({ PIFI_PROGRAM_STATUS: "0" });
    expect(off.tty.written()).not.toContain(PROGRAM_STATUS_QUERY);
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
