import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BridgeHello } from "../src/bridge-wire.js";
import { type PiExit, PiRpcProcess } from "../src/rpc-process.js";
import { ManagedSession, type SessionOutcome } from "../src/session-runtime.js";
import { PiTerminalProcess } from "../src/terminal-process.js";

const hello: BridgeHello = {
  type: "agent.hello",
  version: 1,
  runtimeId: "runtime-a",
  nativeSessionId: "native-a",
  sessionFile: null,
  pid: 123,
  mode: "rpc",
  capabilities: {
    agentTools: true,
    messageDelivery: true,
    editorDraftGuard: true,
    toolPolicy: true,
  },
  context: { humanInputId: "human-a", causalMessageId: null },
};

/** Only the process boundary is mocked; exercise ManagedSession through its public API/events. */
class ProcessStub extends EventEmitter {
  exited: PiExit | null = null;
  request = vi.fn(async (cmd: { type: string }) =>
    cmd.type === "get_state"
      ? { sessionId: hello.nativeSessionId, sessionFile: "/tmp/native-a.jsonl", isStreaming: false }
      : { disposition: "started" },
  );
  bridgeRequest = vi.fn(async () => ({}));
  replyAgent = vi.fn();
  respondUi = vi.fn(async () => {});
  close = vi.fn(async () => {});
}

async function startSession() {
  const proc = new ProcessStub();
  vi.spyOn(PiRpcProcess, "start").mockResolvedValue(proc as unknown as PiRpcProcess);
  const session = new ManagedSession({
    sessionId: "ses_outcome",
    newNativeSessionId: hello.nativeSessionId,
    cwd: "/tmp",
    title: "Outcome",
    profile: { provider: null, model: null, thinking: null, projectTrust: "ask", extraArgs: [] },
  });
  await session.start();
  proc.emit("bridge_features", hello);
  const outcomes: SessionOutcome[] = [];
  session.on("outcome", (o) => outcomes.push(o));
  return { session, proc, outcomes };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const blocked = { state: "blocked", kind: "auth", msg: "Sign in" } as const;

describe("ManagedSession restored outcomes", () => {
  it("waits for the holder snapshot before reconciling a saved wait and keeps the saved error", async () => {
    const proc = new ProcessStub();
    vi.spyOn(PiTerminalProcess, "attach").mockResolvedValue(proc as unknown as PiTerminalProcess);
    const initialOutcome: SessionOutcome = {
      terminalWait: { kind: "auth", message: "Sign in" },
      runError: "Previous run failed",
    };
    const session = new ManagedSession({
      sessionId: "ses_reattached_outcome",
      cwd: "/tmp",
      title: "Reattached outcome",
      profile: { provider: null, model: null, thinking: null, projectTrust: "ask", extraArgs: [] },
      transport: "terminal",
      terminalSocket: "/tmp/holder.sock",
      reattachStarting: true,
      initialOutcome,
    });
    const outcomes: SessionOutcome[] = [];
    session.on("outcome", (outcome) => outcomes.push(outcome));
    const oldRequest = proc.request.getMockImplementation()!;
    proc.request.mockImplementation(async (cmd) => {
      expect(session.terminalWait).toEqual(initialOutcome.terminalWait);
      expect(session.runError).toBe(initialOutcome.runError);
      proc.emit("program_status", blocked);
      return oldRequest(cmd);
    });
    await session.start();
    expect(outcomes).toEqual([]);
    proc.emit("program_status", { state: "idle" });
    expect(outcomes).toEqual([{ ...initialOutcome, terminalWait: null }]);
    // A run that was already in progress need not replay agent_start on reattach.
    proc.emit("event", { type: "agent_settled" });
    expect(outcomes.at(-1)).toEqual({ terminalWait: null, runError: null });
  });
});

describe("ManagedSession terminal waits", () => {
  it("publishes a blocked report after it has held for 500 ms", async () => {
    const { session, proc, outcomes } = await startSession();
    vi.useFakeTimers();
    proc.emit("program_status", blocked);
    vi.advanceTimersByTime(499);
    expect(session.terminalWait).toBeNull();
    vi.advanceTimersByTime(1);
    expect(session.terminalWait).toEqual({ kind: "auth", message: "Sign in" });
    expect(outcomes.at(-1)).toEqual({
      terminalWait: { kind: "auth", message: "Sign in" },
      runError: null,
    });
    expect(session.runtime).toBe("idle");
    proc.emit("program_status", { state: "idle" });
    expect(session.terminalWait).toBeNull();
    expect(outcomes.at(-1)?.terminalWait).toBeNull();
    expect(session.runtime).toBe("idle");
  });

  it("shows no terminal wait while PiFi already shows a card", async () => {
    const { session, proc } = await startSession();
    vi.useFakeTimers();
    proc.emit("ui_request", {
      type: "extension_ui_request",
      id: "dlg_1",
      method: "confirm",
      title: "Allow?",
      message: "x",
    });
    proc.emit("program_status", { state: "blocked", kind: "permission", msg: "Allow?" });
    vi.advanceTimersByTime(1000);
    expect(session.terminalWait).toBeNull();
    expect(session.runtime).toBe("waiting_input");
  });

  it("drops a report the dialog overtakes within the delay", async () => {
    const { session, proc, outcomes } = await startSession();
    vi.useFakeTimers();
    proc.emit("program_status", { state: "blocked", kind: "permission", msg: "Allow?" });
    vi.advanceTimersByTime(200);
    proc.emit("ui_request", {
      type: "extension_ui_request",
      id: "dlg_2",
      method: "confirm",
      title: "Allow?",
      message: "x",
    });
    vi.advanceTimersByTime(1000);
    expect(session.terminalWait).toBeNull();
    expect(outcomes).toEqual([]);
  });

  it("clears the wait when Pi exits", async () => {
    const { session, proc } = await startSession();
    vi.useFakeTimers();
    proc.emit("program_status", blocked);
    vi.advanceTimersByTime(500);
    expect(session.terminalWait).not.toBeNull();
    proc.emit("exit", { code: 0, signal: null, requested: true });
    expect(session.terminalWait).toBeNull();
  });
});

describe("ManagedSession run errors", () => {
  const assistant = (stopReason: string, errorMessage?: string) => ({
    type: "message_end",
    message: { role: "assistant", content: [], stopReason, errorMessage },
  });

  it("records why a run ended with an error until the next run", async () => {
    const { session, proc } = await startSession();
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", assistant("error", "boom\nmore"));
    proc.emit("event", { type: "agent_settled" });
    expect(session.runError).toBe("boom");
    proc.emit("event", { type: "agent_start" });
    expect(session.runError).toBeNull();
  });

  it("forgets an error a retry succeeded after", async () => {
    const { session, proc } = await startSession();
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", assistant("error", "overloaded"));
    proc.emit("event", assistant("stop"));
    proc.emit("event", { type: "agent_settled" });
    expect(session.runError).toBeNull();
  });

  it("does not report an aborted run as an error", async () => {
    const { session, proc, outcomes } = await startSession();
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", assistant("error", "boom"));
    proc.emit("event", { type: "agent_settled", aborted: true });
    expect(session.runError).toBeNull();
    expect(outcomes).toEqual([]);
  });
});
