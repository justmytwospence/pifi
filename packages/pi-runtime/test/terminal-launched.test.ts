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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pifiTerminal from "../src/bridge/pifi-terminal.js";

let dir: string;
let runtime: string;
const saved = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY };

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sy-launch-"));
  runtime = join(dir, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
  delete process.env.PIFI_CONTROL_SOCKET;
  delete process.env.PIFI_LAUNCH;
  delete process.env.PIFI_INSIDE_SESSION;
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
});

afterEach(() => {
  delete process.env.PIFI_INSIDE_SESSION;
  Object.defineProperty(process.stdin, "isTTY", { value: saved.stdin, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: saved.stdout, configurable: true });
  rmSync(dir, { recursive: true, force: true });
});

describe("terminal extension outside and inside a holder", () => {
  it("a Pi started without a PiFi holder gets nothing at all", () => {
    // Even interactive, beside a host agent's runtime directory, with the old enrolment variables.
    process.env.PIFI_STATE_DIR = dir;
    process.env.PIFI_ENROLL_STATE_DIR = dir;
    try {
      const pi = fakePi();
      pifiTerminal(pi);
      pi.emit("session_start", { reason: "startup" }, fakeCtx());
      expect(pi.on).not.toHaveBeenCalled();
      expect(pi.registerTool).not.toHaveBeenCalled();
      expect(readdirSync(runtime)).toEqual([]);
      expect(process.env.PIFI_INSIDE_SESSION).toBeUndefined();
      expect((globalThis as any)[Symbol.for("pifi.terminal.loaded")]).toBeUndefined();
    } finally {
      delete process.env.PIFI_STATE_DIR;
      delete process.env.PIFI_ENROLL_STATE_DIR;
    }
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
      expect(process.env.PIFI_INSIDE_SESSION).toBeUndefined();
    } finally {
      delete process.env.PIFI_CONTROL_SOCKET;
      delete process.env.PIFI_TERMINAL_EXTENSION;
    }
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
      // What this Pi runs is inside a PiFi session (`pifi run` there runs plain Pi).
      expect(process.env.PIFI_INSIDE_SESSION).toBe("1");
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
