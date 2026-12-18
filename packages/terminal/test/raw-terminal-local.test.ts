// @module-tag slow
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket as NetSocket, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resumeClearReport, resumeReport } from "../src/program-resume.js";
import { runRawTerminal } from "../src/raw-terminal.js";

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
  };
}

describe("runRawTerminal on a local holder", () => {
  const holders: Server[] = [];
  const holderDirs: string[] = [];
  const holderSockets: NetSocket[] = [];
  afterEach(async () => {
    for (const s of holderSockets.splice(0)) s.destroy();
    for (const s of holders.splice(0)) await new Promise<void>((r) => s.close(() => r()));
    for (const d of holderDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A Unix socket server standing in for a terminal holder. */
  async function holder(onConnection: (socket: NetSocket) => void) {
    const dir = mkdtempSync(join(tmpdir(), "pifi-rt-"));
    holderDirs.push(dir);
    const socketPath = join(dir, "term-0000abcd.sock");
    const srv = createServer((socket) => {
      holderSockets.push(socket);
      onConnection(socket);
    });
    holders.push(srv);
    await new Promise<void>((r) => srv.listen(socketPath, () => r()));
    return socketPath;
  }

  /** Lines a holder received on one connection, parsed. */
  function lines(socket: NetSocket): any[] {
    const got: any[] = [];
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        got.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    return got;
  }

  const out = (data: string) =>
    `${JSON.stringify({ t: "out", d: Buffer.from(data).toString("base64") })}\n`;
  const viewer = { clientId: null, paneId: null, machine: "mac", auto: false };

  it("attaches to a holder socket", async () => {
    let received: any[] = [];
    let ended = false;
    const socketPath = await holder((socket) => {
      received = lines(socket);
      socket.on("close", () => {
        ended = true;
      });
      socket.write(out("held screen"));
    });
    const tty = fakeTty();
    const done = runRawTerminal({
      local: { socketPath },
      viewer,
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
    });
    await vi.waitFor(() => expect(tty.written()).toContain("held screen"));
    expect(received[0]).toEqual({ role: "viewer", cols: 100, rows: 30, status: true, viewer });
    tty.stdin.write("ab");
    await vi.waitFor(() =>
      expect(received[1]).toEqual({ t: "in", d: Buffer.from("ab").toString("base64") }),
    );
    tty.stdin.write(Buffer.from([0x1d]));
    expect(await done).toEqual({ reason: "detached" });
    await vi.waitFor(() => expect(ended).toBe(true));
  });

  it("ends with the holder's reason when Pi exits", async () => {
    const socketPath = await holder((socket) => {
      socket.write(out("screen"));
      socket.write(`${JSON.stringify({ t: "closed", reason: "Pi exited" })}\n`);
    });
    const tty = fakeTty();
    const result = await runRawTerminal({
      local: { socketPath },
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
    });
    expect(result).toEqual({ reason: "closed", message: "Pi exited" });
  });

  it("retries a lost holder three times", async () => {
    let connections = 0;
    const socketPath = await holder((socket) => {
      connections++;
      socket.destroy();
    });
    const tty = fakeTty();
    const result = await runRawTerminal({
      local: { socketPath },
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
      reconnectDelayMs: () => 5,
    });
    expect(result).toEqual({ reason: "closed", message: "Terminal closed" });
    expect(connections).toBe(4);
    expect(tty.written()).toContain("Reconnecting to session");
  });

  it("a later holder loss gets fresh retries", async () => {
    let connections = 0;
    const socketPath = await holder((socket) => {
      connections++;
      // The third connection reaches Pi (output arrives) before it is lost too.
      if (connections === 3) socket.end(out("screen"));
      else socket.destroy();
    });
    const tty = fakeTty();
    const result = await runRawTerminal({
      local: { socketPath },
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0" },
      reconnectDelayMs: () => 5,
    });
    expect(result).toEqual({ reason: "closed", message: "Terminal closed" });
    // Two losses, then output resets the count: three more retries after the third connection.
    expect(connections).toBe(6);
  });

  it("registers resume once it is known", async () => {
    const token = "local_holder_test_token_0123";
    let socket!: NetSocket;
    const socketPath = await holder((s) => {
      socket = s;
      s.write(out("screen"));
    });
    let set!: (r: { argv: string[]; cwd: string } | null) => void;
    const tty = fakeTty();
    const done = runRawTerminal({
      local: { socketPath },
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0", OSC7577_TOKEN: token },
      onResume: (s) => {
        set = s;
      },
      now: () => 1_795_543_200_000,
    });
    await vi.waitFor(() => expect(tty.written()).toContain("screen"));
    expect(tty.written()).not.toContain("\x1b]7577;");
    const argv = ["pifi", "tui", "ses_1"];
    set({ argv, cwd: "/tmp" });
    set({ argv, cwd: "/tmp" });
    socket.write(out("more"));
    const report = resumeReport(
      { pid: process.pid, time: 1_795_543_200, argv, cwd: "/tmp" },
      token,
    );
    await vi.waitFor(() => expect(tty.written()).toContain(report!));
    expect(tty.written().split(report!).length).toBe(2);
    tty.stdin.write(Buffer.from([0x1d]));
    await done;
    expect(tty.written()).toContain(
      resumeClearReport({ pid: process.pid, time: 1_795_543_200 }, token),
    );
  });

  it("re-registers resume when the session changes", async () => {
    const token = "local_holder_test_token_0123";
    let socket!: NetSocket;
    const socketPath = await holder((s) => {
      socket = s;
      s.write(out("screen"));
    });
    let set!: (r: { argv: string[]; cwd: string } | null) => void;
    const tty = fakeTty();
    const done = runRawTerminal({
      local: { socketPath },
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { PIFI_PROGRAM_STATUS: "0", OSC7577_TOKEN: token },
      onResume: (s) => {
        set = s;
      },
      now: () => 1_795_543_200_000,
    });
    await vi.waitFor(() => expect(tty.written()).toContain("screen"));
    const report = (id: string) =>
      resumeReport(
        { pid: process.pid, time: 1_795_543_200, argv: ["pifi", "tui", id], cwd: "/tmp" },
        token,
      )!;
    set({ argv: ["pifi", "tui", "ses_1"], cwd: "/tmp" });
    await vi.waitFor(() => expect(tty.written()).toContain(report("ses_1")));
    // Mid-sequence output: the new report waits for the next ground boundary.
    socket.write(out("\x1b[3"));
    await vi.waitFor(() => expect(tty.written()).toContain("\x1b[3"));
    set({ argv: ["pifi", "tui", "ses_2"], cwd: "/tmp" });
    expect(tty.written()).not.toContain(report("ses_2"));
    socket.write(out("1mred"));
    await vi.waitFor(() => expect(tty.written()).toContain(report("ses_2")));
    expect(tty.written()).toContain(`\x1b[31mred${report("ses_2")}`);
    expect(tty.written().split(report("ses_1")).length).toBe(2);
    expect(tty.written().split(report("ses_2")).length).toBe(2);
    tty.stdin.write(Buffer.from([0x1d]));
    await done;
  });
});
