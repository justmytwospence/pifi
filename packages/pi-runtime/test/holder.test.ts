// @module-tag slow
import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_STATUS_REPLY } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { fallbackSocketDir, shortSocketPath } from "../src/bridge/socket-paths.js";
import { HOLDER_QUEUE_FULL } from "../src/terminal/holder.js";
import {
  holderScriptPath,
  PiTerminalProcess,
  sweepHolders,
  terminalSupport,
} from "../src/terminal-process.js";
import { makeRuntimeTerminalScope } from "./terminal-scope.js";

const dirs: string[] = [];
const sockets: Socket[] = [];
/** Holders still running after a failed test would keep the worker (and CI) alive. */
const holders: { child: ChildProcess; done: Promise<number | null>; socketPath: string }[] = [];
const scopes: ReturnType<typeof makeRuntimeTerminalScope>[] = [];

function startHolder(
  script: string,
  extraEnv: Record<string, string> = {},
  socketFile?: string,
  sizing?: "smallest" | "latest" | "owner",
): { socketPath: string; pid: number; done: Promise<number | null> } {
  const dir = mkdtempSync(join(tmpdir(), "sy-holder-"));
  dirs.push(dir);
  const socketPath = socketFile ?? join(dir, "h.sock");
  const cfg = {
    socketPath,
    piBin: "/bin/sh",
    args: ["-c", script],
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      TERM: "xterm-256color",
      SOCK: socketPath,
      ...extraEnv,
    },
    cols: 80,
    rows: 24,
    ...(sizing ? { sizing } : {}),
  };
  const child = spawn(process.execPath, [holderScriptPath()], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PIFI_HOLDER_CONFIG: JSON.stringify(cfg) },
  });
  const done = new Promise<number | null>((resolve) => child.once("exit", (c) => resolve(c)));
  holders.push({ child, done, socketPath });
  return { socketPath, pid: child.pid!, done };
}

async function connect(path: string, hello: object) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const s = await new Promise<Socket>((resolve, reject) => {
        const c = createConnection(path);
        c.once("connect", () => resolve(c));
        c.once("error", reject);
      });
      sockets.push(s);
      const lines: any[] = [];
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
      s.write(`${JSON.stringify(hello)}\n`);
      return { s, lines, send: (obj: object) => s.write(`${JSON.stringify(obj)}\n`) };
    } catch {
      if (Date.now() > deadline) throw new Error("holder did not listen");
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

async function until(pred: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const decoded = (lines: any[]) =>
  lines
    .filter((l) => l.t === "out")
    .map((l) => Buffer.from(l.d, "base64").toString("utf8"))
    .join("");

afterEach(async () => {
  const errors: unknown[] = [];
  for (const scope of scopes.splice(0)) {
    try {
      await scope.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  for (const holder of holders.splice(0)) {
    if (holder.child.exitCode === null && holder.child.signalCode === null) {
      try {
        const control = await connect(holder.socketPath, { role: "control" });
        control.send({ type: "holder_kill", signal: "SIGKILL" });
        await until(() => holder.child.exitCode !== null || holder.child.signalCode !== null, 5000);
      } catch (error) {
        errors.push(error);
        holder.child.kill("SIGKILL");
      }
    }
    await holder.done;
  }
  for (const s of sockets.splice(0)) s.destroy();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (errors.length) throw new AggregateError(errors, "holder cleanup failed");
}, 30000);

describe.skipIf(!terminalSupport().ok)("terminal holder", () => {
  it("never buffers dialog commands or their responses, and reports a lost control", async () => {
    const holder = startHolder("sleep 30");
    const first = await connect(holder.socketPath, { role: "control" });
    first.send({ type: "answer_ui", id: "a", requestId: "q" });
    await until(() => first.lines.some((l) => l.id === "a"));
    expect(first.lines.find((l) => l.id === "a")).toMatchObject({
      command: "answer_ui",
      success: false,
      holder: true,
    });
    const extension = await connect(holder.socketPath, { role: "extension" });
    await new Promise((r) => setTimeout(r, 100));
    expect(extension.lines.some((l) => l.type === "answer_ui")).toBe(false);
    first.s.destroy();
    await until(() => extension.lines.some((l) => l.type === "control_detached"));
    extension.send({ type: "response", id: "b", command: "read_device_prompt", success: true });
    extension.send({ type: "marker" });
    await new Promise((r) => setTimeout(r, 100));
    const second = await connect(holder.socketPath, { role: "control" });
    await until(() => second.lines.some((l) => l.type === "marker"));
    expect(second.lines.some((l) => l.id === "b")).toBe(false);
  });

  it("disposes detached holders without affecting another scope", async () => {
    const first = makeRuntimeTerminalScope(PiTerminalProcess);
    const second = makeRuntimeTerminalScope(PiTerminalProcess);
    scopes.push(first, second);
    const a = startHolder("exec cat", {}, shortSocketPath(first.runtimeDir, "term"));
    const b = startHolder("exec cat", {}, shortSocketPath(second.runtimeDir, "term"));
    const viewer = await connect(a.socketPath, { role: "viewer", cols: 80, rows: 24 });
    const control = await connect(a.socketPath, { role: "control" });
    await until(() => control.lines.some((line) => line.type === "holder_status" && line.piPid));
    const piPid = control.lines.find((line) => line.type === "holder_status" && line.piPid).piPid;
    viewer.s.destroy();
    control.s.destroy();
    await first.dispose();
    await first.dispose();
    await a.done;
    expect(() => process.kill(piPid, 0)).toThrow();
    expect(() => process.kill(a.pid, 0)).toThrow();
    expect(existsSync(a.socketPath)).toBe(false);
    const survivor = await connect(b.socketPath, { role: "control" });
    await until(() => survivor.lines.some((line) => line.type === "holder_status" && line.piPid));
    await second.dispose();
    await b.done;
  }, 30000);

  it("cleans only the long-path scope's hashed fallback", async () => {
    const first = makeRuntimeTerminalScope(PiTerminalProcess, {
      runtimeSubpath: "long-".repeat(30),
    });
    const second = makeRuntimeTerminalScope(PiTerminalProcess, {
      runtimeSubpath: "long-".repeat(30),
    });
    scopes.push(first, second);
    const a = startHolder("exec cat", {}, shortSocketPath(first.runtimeDir, "term"));
    const b = startHolder("exec cat", {}, shortSocketPath(second.runtimeDir, "term"));
    expect(a.socketPath.startsWith(`${fallbackSocketDir(first.runtimeDir)}/`)).toBe(true);
    expect(b.socketPath.startsWith(`${fallbackSocketDir(second.runtimeDir)}/`)).toBe(true);
    const viewer = await connect(a.socketPath, { role: "viewer", cols: 80, rows: 24 });
    const firstControl = await connect(a.socketPath, { role: "control" });
    await until(() =>
      firstControl.lines.some((line) => line.type === "holder_status" && line.piPid),
    );
    viewer.s.destroy();
    firstControl.s.destroy();
    const survivor = await connect(b.socketPath, { role: "control" });
    await until(() => survivor.lines.some((line) => line.type === "holder_status" && line.piPid));
    await first.dispose();
    await a.done;
    expect(existsSync(fallbackSocketDir(first.runtimeDir))).toBe(false);
    expect(existsSync(b.socketPath)).toBe(true);
    // A fresh control handshake proves the other holder is still listening.
    const check = await connect(b.socketPath, { role: "control" });
    await until(() => check.lines.some((line) => line.type === "holder_status" && line.piPid));
    await second.dispose();
    await b.done;
    expect(existsSync(fallbackSocketDir(second.runtimeDir))).toBe(false);
  }, 30000);
  it("reads OSC 7501 reports and keeps them out of viewer output", async () => {
    const h = startHolder(
      "sleep 0.5; printf 'a\\033]7501;state=blocked:kind=auth:msg=aGk=\\033\\\\b\\n'; exec cat",
    );
    const v = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 24 });
    await until(() => decoded(v.lines).includes("ab"));
    expect(decoded(v.lines)).not.toContain("7501");
    // A control that attaches afterwards still gets the latest report.
    const control = await connect(h.socketPath, { role: "control" });
    await until(() => control.lines.some((l) => l.type === "holder_program_status"));
    expect(control.lines.find((l) => l.type === "holder_program_status").root).toEqual({
      state: "blocked",
      kind: "auth",
      msg: "hi",
    });
  }, 30000);

  it("answers the OSC 7501 support query", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sy-holder-reply-"));
    dirs.push(dir);
    const out = join(dir, "reply");
    startHolder(`stty raw -echo; printf '\\033]7501;?\\033\\\\'; head -c 10 > "$OUT"; exec cat`, {
      OUT: out,
    });
    await until(() => existsSync(out) && readFileSync(out, "utf8").length === 10);
    expect(readFileSync(out, "utf8")).toBe(PROGRAM_STATUS_REPLY);
  }, 30000);

  it("paints the screen for a viewer, echoes input, and resizes", async () => {
    const h = startHolder("printf ready; exec cat");
    await new Promise((r) => setTimeout(r, 300));
    const v = await connect(h.socketPath, { role: "viewer", cols: 90, rows: 20 });
    await until(() => decoded(v.lines).includes("ready"));
    v.send({ t: "in", d: Buffer.from("abc\r").toString("base64") });
    await until(() => decoded(v.lines).includes("abc"));
    v.send({ t: "resize", cols: 100, rows: 30 });
    const c = await connect(h.socketPath, { role: "control" });
    await until(() => c.lines.some((l) => l.type === "holder_status"));
    c.send({ type: "holder_kill", signal: "SIGTERM" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    expect(c.lines.find((l) => l.type === "holder_exit")).toMatchObject({ signal: "SIGTERM" });
    await h.done;
    expect(existsSync(h.socketPath)).toBe(false);
  });

  const SIZE_SCRIPT = `trap 'echo SIZE:$(stty size)' WINCH; echo ready; while :; do sleep 0.05; done`;
  const sizes = (lines: any[]) =>
    [...decoded(lines).matchAll(/SIZE:(\d+) (\d+)/g)].map((m) => `${m[2]}x${m[1]}`);

  it("smallest sizing uses the minimum over viewers", async () => {
    const h = startHolder(SIZE_SCRIPT, {}, undefined, "smallest");
    await new Promise((r) => setTimeout(r, 300));
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    const b = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 50 });
    await until(() => sizes(a.lines).at(-1) === "80x40");
    b.s.destroy();
    await until(() => sizes(a.lines).at(-1) === "120x40");
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await h.done;
  });

  it("owner sizing: an active viewer owns the size, a passive one does not, claim takes it, and the owner's close hands it back", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const sz = (lines: any[]) => lines.filter((l) => l.t === "size");
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    expect(sz(a.lines).at(-1)).toMatchObject({ cols: 120, rows: 40, owner: true });
    const p = await connect(h.socketPath, { role: "viewer", cols: 60, rows: 20, passive: true });
    await until(() => sz(p.lines).length > 0);
    expect(sz(p.lines).at(-1)).toMatchObject({ cols: 120, rows: 40, owner: false });
    p.send({ t: "resize", cols: 50, rows: 20 });
    await new Promise((r) => setTimeout(r, 200));
    expect(sizes(a.lines).at(-1) ?? "120x40").not.toBe("50x20");
    p.send({ t: "claim" });
    await until(() => sizes(a.lines).at(-1) === "50x20");
    expect(sz(p.lines).at(-1)).toMatchObject({ owner: true });
    p.s.destroy();
    await until(() => sizes(a.lines).at(-1) === "120x40");
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await h.done;
  });

  const kill = async (h: { socketPath: string; done: Promise<number | null> }) => {
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await h.done;
  };
  const viewersOf = (lines: any[]) => lines.filter((l) => l.type === "holder_viewers");

  it("the leader moves to the next viewer when the owner leaves", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const c = await connect(h.socketPath, { role: "control" });
    await connect(h.socketPath, { role: "viewer", cols: 100, rows: 30 });
    await until(() => viewersOf(c.lines).at(-1)?.viewers.length === 1);
    const b = await connect(h.socketPath, { role: "viewer", cols: 90, rows: 20 });
    await until(() => viewersOf(c.lines).at(-1).viewers.length === 2);
    expect(
      viewersOf(c.lines)
        .at(-1)
        .viewers.map((v: any) => v.leader),
    ).toEqual([false, true]);
    b.s.destroy();
    await until(() => viewersOf(c.lines).at(-1).viewers.length === 1);
    expect(viewersOf(c.lines).at(-1).viewers[0]).toMatchObject({ id: "v1", leader: true });
    await kill(h);
  });

  it("Pi's exit reports no viewers", async () => {
    const h = startHolder("sleep 1; exit 0");
    await new Promise((r) => setTimeout(r, 300));
    const c = await connect(h.socketPath, { role: "control" });
    await connect(h.socketPath, { role: "viewer", cols: 100, rows: 30 });
    await until(() => viewersOf(c.lines).at(-1)?.viewers.length === 1);
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    expect(viewersOf(c.lines).at(-1).viewers).toEqual([]);
    await h.done;
  });

  it("reports viewers to the control and replays them", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const c = await connect(h.socketPath, { role: "control" });
    const a = await connect(h.socketPath, {
      role: "viewer",
      cols: 100,
      rows: 30,
      viewer: { clientId: "herdr:default@mac", paneId: "p1", machine: "mac", auto: true },
    });
    await until(() => viewersOf(c.lines).length > 0);
    expect(viewersOf(c.lines).at(-1).viewers).toEqual([
      {
        id: "v1",
        clientId: "herdr:default@mac",
        paneId: "p1",
        machine: "mac",
        auto: true,
        leader: true,
        passive: false,
      },
    ]);
    // Unvalidated fields are coerced.
    await connect(h.socketPath, {
      role: "viewer",
      cols: 90,
      rows: 20,
      passive: true,
      viewer: { clientId: 5, machine: "web", auto: "yes" },
    });
    await until(() => viewersOf(c.lines).at(-1).viewers.length === 2);
    expect(viewersOf(c.lines).at(-1).viewers[1]).toEqual({
      id: "v2",
      clientId: null,
      paneId: null,
      machine: "web",
      auto: false,
      leader: false,
      passive: true,
    });
    // A control that attaches afterwards gets the current list.
    const c2 = await connect(h.socketPath, { role: "control" });
    await until(() => viewersOf(c2.lines).length > 0);
    expect(viewersOf(c2.lines).at(-1).viewers).toHaveLength(2);
    a.s.destroy();
    await until(() => viewersOf(c2.lines).at(-1).viewers.length === 1);
    await kill(h);
  });

  it("a viewer that types takes the size", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    const b = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 30 });
    await until(() => sizes(a.lines).at(-1) === "80x30");
    a.send({ t: "resize", cols: 120, rows: 40 });
    a.send({ t: "in", d: Buffer.from("x").toString("base64") });
    await until(() => sizes(a.lines).at(-1) === "120x40");
    expect(a.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    expect(b.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: false });
    await kill(h);
  });

  it("a terminal's query replies do not take the size", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    const b = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 30 });
    await until(() => sizes(a.lines).at(-1) === "80x30");
    a.send({ t: "resize", cols: 120, rows: 40 });
    a.send({ t: "in", d: Buffer.from("\x1b[?62;22c").toString("base64") });
    await new Promise((r) => setTimeout(r, 300));
    expect(a.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: false });
    expect(b.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    await kill(h);
  });

  it("a mirror's own view does not take the lead by attaching", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const auto = { clientId: "herdr:default@mac", paneId: "p1", machine: "mac", auto: true };
    // Alone, it leads: nobody else sizes the terminal.
    const m = await connect(h.socketPath, { role: "viewer", cols: 90, rows: 30, viewer: auto });
    await until(() => decoded(m.lines).includes("ready"));
    expect(m.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => sizes(a.lines).at(-1) === "120x40");
    // A second mirror view arrives: the person's terminal keeps the lead and its size.
    const m2 = await connect(h.socketPath, { role: "viewer", cols: 60, rows: 20, viewer: auto });
    await until(() => m2.lines.some((l) => l.t === "size"));
    await new Promise((r) => setTimeout(r, 200));
    expect(a.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    expect(m2.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: false });
    expect(sizes(a.lines).at(-1)).toBe("120x40");
    // Typed in, it leads.
    m2.send({ t: "in", d: Buffer.from("x").toString("base64") });
    await until(() => sizes(a.lines).at(-1) === "60x20");
    expect(m2.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    await kill(h);
  });

  it("a passive viewer never takes it", async () => {
    const h = startHolder(SIZE_SCRIPT);
    await new Promise((r) => setTimeout(r, 300));
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    const p = await connect(h.socketPath, {
      role: "viewer",
      cols: 60,
      rows: 20,
      passive: true,
    });
    await until(() => p.lines.some((l) => l.t === "size"));
    p.send({ t: "in", d: Buffer.from("x").toString("base64") });
    await new Promise((r) => setTimeout(r, 300));
    expect(p.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: false });
    expect(a.lines.filter((l) => l.t === "size").at(-1)).toMatchObject({ owner: true });
    expect(sizes(a.lines).at(-1) ?? "120x40").not.toBe("60x20");
    await kill(h);
  });

  it("answers a DA1 query while nobody is attached and stays silent with a viewer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sy-holder-da1-"));
    dirs.push(dir);
    const none = join(dir, "none");
    const some = join(dir, "some");
    const script = (out: string) =>
      `stty raw -echo; sleep 1; printf '\\033[c'; head -c 1 > "${out}"; exec cat`;
    const a = startHolder(script(none));
    await until(() => existsSync(none) && readFileSync(none, "utf8").length === 1, 10000);
    expect(readFileSync(none, "utf8")).toBe("\x1b");
    const b = startHolder(script(some));
    await new Promise((r) => setTimeout(r, 200));
    await connect(b.socketPath, { role: "viewer", cols: 80, rows: 24 });
    await new Promise((r) => setTimeout(r, 2000));
    expect(existsSync(some) ? readFileSync(some, "utf8") : "").toBe("");
    await kill(a);
    await kill(b);
  }, 30000);

  it("sends status frames to a viewer that asked", async () => {
    const h = startHolder(
      "sleep 1; printf '\\033]7501;state=working\\033\\\\'; sleep 0.3; printf '\\033]7501;state=clear\\033\\\\'; exec cat",
    );
    await new Promise((r) => setTimeout(r, 300));
    const v = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 24, status: true });
    const plain = await connect(h.socketPath, { role: "viewer", cols: 80, rows: 24 });
    const st = (lines: any[]) => lines.filter((l) => l.t === "status").map((l) => l.status);
    await until(() => st(v.lines).length >= 3, 10000);
    expect(st(v.lines)).toEqual([null, { state: "working" }, null]);
    expect(st(plain.lines)).toEqual([]);
    await kill(h);
  }, 30000);

  it("latest sizing follows the last resize", async () => {
    const h = startHolder(SIZE_SCRIPT, {}, undefined, "latest");
    await new Promise((r) => setTimeout(r, 300));
    const a = await connect(h.socketPath, { role: "viewer", cols: 120, rows: 40 });
    await until(() => decoded(a.lines).includes("ready"));
    await connect(h.socketPath, { role: "viewer", cols: 80, rows: 50 });
    await until(() => sizes(a.lines).at(-1) === "80x50");
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await h.done;
  });

  it("buffers extension records until a control attaches, reporting a gap on overflow", async () => {
    const h = startHolder("exec cat");
    const ext = await connect(h.socketPath, { role: "extension" });
    for (let i = 0; i < 20001; i++) ext.s.write(`${JSON.stringify({ type: "n", i })}\n`);
    await new Promise((r) => setTimeout(r, 500));
    const c = await connect(h.socketPath, { role: "control" });
    await until(() => c.lines.filter((l) => l.type === "n").length === 20000, 10000);
    const kinds = c.lines.map((l) => l.type);
    expect(kinds.indexOf("holder_gap")).toBeLessThan(kinds.indexOf("n"));
    const ns = c.lines.filter((l) => l.type === "n").map((l) => l.i);
    expect(ns[0]).toBe(1);
    expect(ns.at(-1)).toBe(20000);
    // Control lines reach the extension; the extension hears that a control attached.
    await until(() => ext.lines.some((l) => l.type === "control_attached"));
    c.send({ type: "ping", id: "x" });
    await until(() => ext.lines.some((l) => l.type === "ping"));
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    await h.done;
  });

  it("listens before it spawns Pi", async () => {
    // Capture what the child observed at startup; a viewer can attach between the initial
    // PTY output and the screen snapshot, which is unrelated to socket/spawn ordering.
    const h = startHolder(
      'if [ -S "$SOCK" ]; then echo listening; else echo early; fi > "$SOCK.order"; exec cat',
    );
    const result = `${h.socketPath}.order`;
    await until(() => existsSync(result) && statSync(result).size > 0);
    expect(readFileSync(result, "utf8").trim()).toBe("listening");
    expect(statSync(h.socketPath).mode & 0o777).toBe(0o600);
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    await h.done;
  });

  it("reports the last screen lines with its exit", async () => {
    const h = startHolder("printf 'first\\nboom\\n'; exit 3");
    await new Promise((r) => setTimeout(r, 300));
    const c = await connect(h.socketPath, { role: "control" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    expect(c.lines.find((l) => l.type === "holder_exit")).toMatchObject({
      code: 3,
      screen: expect.arrayContaining(["boom"]),
    });
    await h.done;
  });

  it("keeps Pi's exit on disk until a control collects it", async () => {
    const h = startHolder("printf 'bye\\n'; exit 2");
    const exitFile = `${h.socketPath}.exit.json`;
    await until(() => existsSync(exitFile));
    expect(JSON.parse(readFileSync(exitFile, "utf8"))).toMatchObject({
      code: 2,
      screen: expect.arrayContaining(["bye"]),
    });
    const c = await connect(h.socketPath, { role: "control" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    expect(c.lines.find((l) => l.type === "holder_exit")).toMatchObject({ code: 2 });
    await h.done;
    expect(existsSync(exitFile)).toBe(false);
  });

  it("the exit file records Pi's shutdown reason", async () => {
    const h = startHolder("exec cat");
    const exitFile = `${h.socketPath}.exit.json`;
    const ext = await connect(h.socketPath, { role: "extension" });
    ext.send({ type: "pi_shutdown", reason: "quit", signal: null });
    await new Promise((r) => setTimeout(r, 200));
    const c = await connect(h.socketPath, { role: "control" });
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await until(() => existsSync(exitFile));
    expect(JSON.parse(readFileSync(exitFile, "utf8"))).toMatchObject({
      shutdown: { reason: "quit", signal: null },
    });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    await h.done;
  });

  it("fails commands beyond its queue", async () => {
    const h = startHolder("exec cat");
    const c = await connect(h.socketPath, { role: "control" });
    for (let i = 1; i <= 1001; i++) c.send({ type: "get_state", id: `q${i}` });
    await until(() => c.lines.some((l) => l.id === "q1001"));
    expect(c.lines.find((l) => l.id === "q1001")).toMatchObject({
      type: "response",
      success: false,
      error: HOLDER_QUEUE_FULL,
    });
    expect(c.lines.some((l) => l.id === "q1000")).toBe(false);
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    await h.done;
  });

  it("a holder killed before a control attaches exits promptly", async () => {
    const h = startHolder("exec cat");
    await until(() => existsSync(h.socketPath));
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    process.kill(h.pid, "SIGTERM");
    await h.done;
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("sweepHolders kills holders nobody references and keeps the rest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sy-sweep-"));
    dirs.push(dir);
    const a = startHolder("exec cat", {}, join(dir, "term-aaaaaaaa.sock"));
    const b = startHolder("exec cat", {}, join(dir, "term-bbbbbbbb.sock"));
    await until(() => existsSync(a.socketPath) && existsSync(b.socketPath));
    const stale = join(dir, "term-cccccccc.sock");
    writeFileSync(stale, "");
    const oldLog = join(dir, "term-dddddddd.log");
    writeFileSync(oldLog, "old");
    const eightDays = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
    utimesSync(oldLog, eightDays, eightDays);
    const recentLog = join(dir, "term-eeeeeeee.log");
    writeFileSync(recentLog, "new");
    // Launch markers, metas, specs and redirects of launched holders and the host's session
    // markers go with their holders.
    const sideFiles = (sock: string) => [
      `${sock}.json`,
      `${sock}.session`,
      `${sock}.launch`,
      `${sock}.spec.json`,
      `${sock}.redirect`,
    ];
    const gone = join(dir, "term-ffffffff.sock");
    for (const sock of [a.socketPath, b.socketPath, stale, gone])
      for (const f of sideFiles(sock)) writeFileSync(f, "x");

    const swept = await sweepHolders({ dirs: [dir], keep: new Set([a.socketPath]) });
    expect(swept.killed).toEqual([b.socketPath]);
    expect(swept.removed).toEqual([stale]);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(oldLog)).toBe(false);
    expect(existsSync(recentLog)).toBe(true);
    for (const sock of [b.socketPath, stale, gone])
      for (const f of sideFiles(sock)) expect(existsSync(f), f).toBe(false);
    for (const f of sideFiles(a.socketPath)) expect(existsSync(f), f).toBe(true);
    await b.done;
    // The kept holder still answers.
    const c = await connect(a.socketPath, { role: "control" });
    await until(() => c.lines.some((l) => l.type === "holder_status"));
    c.send({ type: "holder_kill", signal: "SIGKILL" });
    await until(() => c.lines.some((l) => l.type === "holder_exit"));
    await a.done;
  });
});
