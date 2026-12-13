import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BridgeAgentRequest,
  BridgeAgentResult,
  BridgeConfiguration,
  BridgeHello,
} from "../src/bridge-wire.js";
import { type PiExit, PiRpcProcess } from "../src/rpc-process.js";
import { ManagedSession } from "../src/session-runtime.js";
import { currentTerminalFingerprint, PiTerminalProcess } from "../src/terminal-process.js";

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
const configuration: BridgeConfiguration = {
  version: 1,
  sessionId: "ses_agent",
  runtimeId: hello.runtimeId,
  nativeSessionId: hello.nativeSessionId,
  bindingId: "binding-a",
  features: ["agentRequests.v1", "policies.v1"],
  coordinatorConnected: true,
  policyRequired: true,
  sessionUrl: "https://pifi.example/sessions/ses_agent",
};
const configured = {
  configured: true,
  agentTools: true,
  messageDelivery: true,
  policyRequired: true,
  policyState: "active",
  policyPhases: ["tool_call", "request"],
};
const request: BridgeAgentRequest = {
  type: "agent.request",
  requestId: "request-a",
  sessionId: configuration.sessionId,
  runtimeId: hello.runtimeId,
  nativeSessionId: hello.nativeSessionId,
  bindingId: configuration.bindingId,
  context: hello.context,
  method: "inbox.read",
  args: {},
};

/** Only the process boundary is mocked; exercise ManagedSession through its public API/events. */
class ProcessStub extends EventEmitter {
  exited: PiExit | null = null;
  request = vi.fn(async (cmd: { type: string }) =>
    cmd.type === "get_state"
      ? {
          sessionId: hello.nativeSessionId,
          sessionFile: "/tmp/native-a.jsonl",
          isStreaming: false,
        }
      : { disposition: "started" },
  );
  bridgeRequest = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => configured);
  replyAgent = vi.fn();
}

async function startSession(announce = true) {
  const proc = new ProcessStub();
  vi.spyOn(PiRpcProcess, "start").mockResolvedValue(proc as unknown as PiRpcProcess);
  const session = new ManagedSession({
    sessionId: configuration.sessionId,
    newNativeSessionId: hello.nativeSessionId,
    cwd: "/tmp",
    title: "Agent contract",
    profile: {
      provider: null,
      model: null,
      thinking: null,
      projectTrust: "ask",
      extraArgs: [],
    },
  });
  await session.start();
  if (announce) proc.emit("bridge_features", hello);
  return { session, proc };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ManagedSession settled deliveries", () => {
  const inbox = (deliveryId: string) => ({
    type: "message_end",
    message: {
      role: "custom",
      customType: "pifi-inbox",
      content: "[PiFi message]",
      display: true,
      details: { version: 1, deliveryId },
    },
  });

  it("reports the PiFi messages each run took in, including one appended while idle", async () => {
    const { session, proc } = await startSession();
    const settled: { deliveryIds: string[] }[] = [];
    const delivered: string[] = [];
    session.on("settled", (info) => settled.push(info));
    // Each one as it arrives too, so the host can keep it past a lost settle.
    session.on("delivery", (id) => delivered.push(id));
    proc.emit("event", inbox("msg_idle"));
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", inbox("msg_run"));
    proc.emit("event", inbox("msg_run"));
    proc.emit("event", { type: "agent_settled" });
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", { type: "agent_settled" });
    expect(settled.map((s) => s.deliveryIds)).toEqual([["msg_idle", "msg_run"], []]);
    expect(delivered).toEqual(["msg_idle", "msg_run"]);
  });

  const toolEnd = (isError: boolean, text: string) => ({
    type: "tool_execution_end",
    toolCallId: `call-${text}`,
    toolName: "bash",
    isError,
    result: { content: [{ type: "text", text }] },
  });
  const assistant = (message: Record<string, unknown>) => ({
    type: "message_end",
    message: { role: "assistant", content: [], ...message },
  });

  it("says why a run ended: on a tool error, a provider error or an abort, not after a reply", async () => {
    const { session, proc } = await startSession();
    const reasons: (string | null | undefined)[] = [];
    session.on("settled", (info) => reasons.push(info.endReason));
    // A blocked tool call ends the run on its error.
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", toolEnd(true, "Cannot verify workspace boundary"));
    proc.emit("event", { type: "agent_settled" });
    // An error the run went on from is not why it ended.
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", toolEnd(true, "first try failed"));
    proc.emit("event", assistant({ content: [{ type: "text", text: "Done." }] }));
    proc.emit("event", { type: "agent_settled" });
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", assistant({ stopReason: "error", errorMessage: "overloaded" }));
    proc.emit("event", { type: "agent_settled" });
    proc.emit("event", { type: "agent_start" });
    proc.emit("event", { type: "agent_settled", aborted: true });
    expect(reasons).toEqual([
      "bash failed: Cannot verify workspace boundary",
      undefined,
      "Provider error: overloaded",
      "The run was aborted.",
    ]);
  });
});

describe("ManagedSession agent bridge contract", () => {
  it("emits the actual nested-capability hello without projecting protection into it", async () => {
    const { session, proc } = await startSession(false);
    expect(session.snapshot().bridge).toBeNull();
    const features = vi.fn();
    session.on("bridge_features", features);
    proc.emit("bridge_features", hello);
    expect(features).toHaveBeenCalledExactlyOnceWith(hello);
    expect(session.bridgeFeatures).toEqual(hello);
    expect(session.snapshot().bridge).toEqual({
      version: 1,
      runtimeId: hello.runtimeId,
      nativeSessionId: hello.nativeSessionId,
      agentTools: false,
      messageDelivery: false,
      policyState: "initializing",
      policyPhases: [],
    });
    features.mock.calls[0][0].capabilities.toolPolicy = false;
    const copy = session.bridgeFeatures!;
    copy.context.humanInputId = "changed";
    expect(session.bridgeFeatures).toEqual(hello);
  });

  it("waits for the configure receipt and preserves its enabled state separately from hello", async () => {
    const { session, proc } = await startSession();
    const deferred = Promise.withResolvers<unknown>();
    proc.bridgeRequest.mockReturnValueOnce(deferred.promise);
    const options = { timeoutMs: 30000, signal: new AbortController().signal };
    const pending = session.configureAgent(configuration, options);
    expect(proc.bridgeRequest).toHaveBeenCalledExactlyOnceWith("configure", configuration, options);
    expect(session.bridgeState?.policyState).toBe("initializing");
    deferred.resolve(configured);
    await expect(pending).resolves.toBe(configured);
    expect(session.bridgeState).toMatchObject({
      agentTools: true,
      messageDelivery: true,
      policyState: "active",
      policyPhases: ["tool_call", "request"],
    });
    expect(session.bridgeFeatures).toEqual(hello);
    const snapshot = session.snapshot();
    snapshot.bridge!.policyPhases.length = 0;
    expect(session.bridgeState?.policyPhases).toEqual(["tool_call", "request"]);

    const disabled = {
      ...configured,
      agentTools: false,
      messageDelivery: false,
      policyState: "unsupported",
      policyPhases: [],
    };
    proc.bridgeRequest.mockResolvedValueOnce(disabled);
    await expect(
      session.configureAgent({ ...configuration, bindingId: "binding-disabled", features: [] }),
    ).resolves.toBe(disabled);
    expect(session.bridgeState).toMatchObject({
      agentTools: false,
      messageDelivery: false,
      policyState: "unsupported",
      policyPhases: [],
    });
    expect(session.bridgeFeatures?.capabilities.toolPolicy).toBe(true);
  });

  it("rejects substituted configure identities instead of silently overwriting them", async () => {
    const { session, proc } = await startSession();
    for (const key of ["sessionId", "runtimeId", "nativeSessionId"] as const) {
      await expect(
        session.configureAgent({ ...configuration, [key]: "substituted" }),
      ).rejects.toMatchObject({ code: "conflict" });
    }
    expect(proc.bridgeRequest).not.toHaveBeenCalled();
  });

  it("does not interpret configured:true or a failed command as active protection", async () => {
    const { session, proc } = await startSession();
    proc.bridgeRequest.mockResolvedValueOnce({ configured: true });
    await expect(session.configureAgent(configuration)).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(session.bridgeState?.policyState).toBe("initializing");
    await session.configureAgent(configuration);
    proc.bridgeRequest.mockRejectedValueOnce(new Error("socket closed"));
    await expect(session.configureAgent(configuration)).rejects.toThrow("socket closed");
    expect(session.bridgeState?.policyState).toBe("initializing");
  });

  it.each(["same hello", "new runtime", "new native", "lost", "exit"])(
    "fences an in-flight configure after %s",
    async (change) => {
      const { session, proc } = await startSession();
      const deferred = Promise.withResolvers<unknown>();
      proc.bridgeRequest.mockReturnValueOnce(deferred.promise);
      const pending = session.configureAgent(configuration);
      const assertion = expect(pending).rejects.toMatchObject({ code: "conflict" });
      if (change === "lost") proc.emit("bridge_lost");
      else if (change === "exit") proc.emit("exit", { code: 0, signal: null, requested: true });
      else
        proc.emit("bridge_features", {
          ...hello,
          ...(change === "new runtime" ? { runtimeId: "runtime-b" } : {}),
          ...(change === "new native" ? { nativeSessionId: "native-b" } : {}),
        });
      deferred.resolve(configured);
      await assertion;
      expect(session.bridgeState?.policyState).not.toBe("active");
    },
  );

  it("forwards the direct request/result lane with bindingId while a prompt is pending", async () => {
    const { session, proc } = await startSession();
    const deferred = Promise.withResolvers<any>();
    proc.request.mockReturnValueOnce(deferred.promise);
    const prompt = session.prompt("hello");
    const seen = vi.fn();
    session.on("agent_request", seen);
    proc.emit("agent_request", request);
    expect(seen).toHaveBeenCalledExactlyOnceWith(request);
    const reply: BridgeAgentResult = {
      type: "agent.result",
      requestId: request.requestId,
      runtimeId: request.runtimeId,
      bindingId: request.bindingId,
      ok: true,
      result: { messages: [] },
    };
    session.replyAgent(reply);
    expect(proc.replyAgent).toHaveBeenCalledExactlyOnceWith(reply);
    session.replyAgent({ ...reply, runtimeId: "obsolete" });
    expect(proc.replyAgent).toHaveBeenCalledTimes(1);
    for (const key of ["sessionId", "runtimeId", "nativeSessionId"] as const)
      proc.emit("agent_request", { ...request, [key]: "substituted" });
    expect(seen).toHaveBeenCalledTimes(1);
    deferred.resolve({ disposition: "started" });
    await prompt;
  });

  it("preserves busy state across multiple policy waits and clears waits on reannouncement/loss", async () => {
    const { session, proc } = await startSession();
    await session.configureAgent(configuration);
    proc.emit("event", { type: "agent_start" });
    session.setPolicyWaiting("decision-a", true);
    session.setPolicyWaiting("decision-b", true);
    expect(session.runtime).toBe("waiting_input");
    session.setPolicyWaiting("decision-a", false);
    expect(session.runtime).toBe("waiting_input");
    session.setPolicyWaiting("decision-b", false);
    expect(session.runtime).toBe("running");
    session.setPolicyWaiting("decision-a", true);
    proc.emit("bridge_features", hello);
    expect(session.snapshot().policyWaiting).toEqual([]);
    expect(session.bridgeState?.policyState).toBe("initializing");
    expect(session.runtime).toBe("running");
    session.setPolicyWaiting("decision-a", true);
    const lost = vi.fn();
    session.on("bridge_lost", lost);
    proc.emit("event", {
      type: "pifi_native",
      sessionId: "native-b",
      sessionFile: "/tmp/native-b.jsonl",
    });
    expect(session.bridgeFeatures).toBeNull();
    expect(session.bridgeState?.policyState).toBe("lost");
    expect(session.snapshot().policyWaiting).toEqual([]);
    expect(lost).toHaveBeenCalledTimes(1);
    const seen = vi.fn();
    session.on("agent_request", seen);
    proc.emit("agent_request", request);
    expect(seen).not.toHaveBeenCalled();
  });

  describe("resource reads", () => {
    const snapshot = {
      cwd: "/tmp",
      projectTrusted: null,
      reportedExtensionPaths: ["/tmp/plugin.ts"],
      hasEditorDraft: true,
      pendingDialogs: 1,
    };
    async function readable() {
      const f = await startSession(false);
      f.proc.emit("bridge_features", {
        ...hello,
        capabilities: { ...hello.capabilities, resourceSnapshot: true },
      });
      await f.session.configureAgent(configuration);
      f.proc.bridgeRequest.mockClear();
      return f;
    }
    it("returns a validated snapshot pinned to runtime/native/binding with a five-second timeout", async () => {
      const { session, proc } = await readable();
      proc.bridgeRequest.mockResolvedValueOnce(snapshot);
      await expect(session.resources()).resolves.toEqual({
        ...snapshot,
        runtimeId: hello.runtimeId,
        nativeSessionId: hello.nativeSessionId,
        bindingId: configuration.bindingId,
      });
      expect(proc.bridgeRequest).toHaveBeenCalledExactlyOnceWith(
        "resources.snapshot",
        {},
        { timeoutMs: 5000 },
      );
    });
    it("clearly rejects old bridges and an unconfigured live bridge", async () => {
      const { session, proc } = await startSession();
      await expect(session.resources()).rejects.toMatchObject({ code: "unsupported_capability" });
      proc.emit("bridge_features", {
        ...hello,
        capabilities: { ...hello.capabilities, resourceSnapshot: true },
      });
      await expect(session.resources()).rejects.toMatchObject({ code: "conflict" });
      expect(proc.bridgeRequest).not.toHaveBeenCalled();
    });
    it.each(["hello", "binding", "lost"])("discards a read invalidated by %s", async (change) => {
      const { session, proc } = await readable();
      const result = Promise.withResolvers<unknown>();
      proc.bridgeRequest.mockReturnValueOnce(result.promise);
      const reading = session.resources();
      const rejected = expect(reading).rejects.toMatchObject({ code: "conflict" });
      if (change === "hello") proc.emit("bridge_features", hello);
      else if (change === "lost") proc.emit("bridge_lost");
      else await session.configureAgent({ ...configuration, bindingId: "binding-b" });
      result.resolve(snapshot);
      await rejected;
    });
    it("rejects invalid and oversized responses", async () => {
      const { session, proc } = await readable();
      for (const value of [
        { ...snapshot, projectTrusted: "yes" },
        { ...snapshot, privateDraft: "secret" },
        { ...snapshot, reportedExtensionPaths: Array(2049).fill("/tmp/p.ts") },
      ]) {
        proc.bridgeRequest.mockResolvedValueOnce(value);
        await expect(session.resources()).rejects.toMatchObject({ code: "invalid_request" });
      }
    });
  });

  describe("native reload completion", () => {
    async function terminal(capable = true) {
      const f = await startSession(false);
      // Preserve the process boundary stubs while exercising the terminal-only runtime API.
      Object.setPrototypeOf(f.proc, PiTerminalProcess.prototype);
      f.proc.emit("bridge_features", {
        ...hello,
        mode: "terminal",
        capabilities: { ...hello.capabilities, resourceSnapshot: capable },
      });
      f.proc.request.mockClear();
      return f;
    }
    it("subscribes before sending and accepts a fast replacement, never just an ACK", async () => {
      const { session, proc } = await terminal();
      proc.request.mockImplementationOnce(async () => {
        expect(session.listenerCount("bridge_features")).toBe(1);
        proc.emit("bridge_features", { ...hello, runtimeId: "runtime-b" });
        return {} as any;
      });
      await session.reload();
      expect(proc.request).toHaveBeenCalledExactlyOnceWith({ type: "reload" }, 30000);
      expect(session.listenerCount("bridge_features")).toBe(0);
      expect(session.listenerCount("exit")).toBe(0);
    });
    it("ignores reconnects of the old runtime and rejects concurrent reloads", async () => {
      const { session, proc } = await terminal();
      let done = false;
      const reload = session.reload().then(() => {
        done = true;
      });
      await expect(session.reload()).rejects.toMatchObject({ code: "conflict" });
      proc.emit("bridge_features", hello);
      await Promise.resolve();
      expect(done).toBe(false);
      proc.emit("bridge_features", { ...hello, runtimeId: "runtime-b" });
      await reload;
      expect(proc.request).toHaveBeenCalledTimes(1);
    });
    it("times out as unknown outcome without retrying and cleans up every listener", async () => {
      const { session, proc } = await terminal();
      vi.useFakeTimers();
      const reload = session.reload();
      const rejected = expect(reload).rejects.toMatchObject({
        code: "timeout",
        message:
          "Pi reload was requested but completion could not be confirmed. Check the terminal before retrying.",
      });
      await vi.advanceTimersByTimeAsync(30000);
      await rejected;
      expect(proc.request).toHaveBeenCalledTimes(1);
      expect(session.listenerCount("bridge_features")).toBe(0);
      expect(session.listenerCount("exit")).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
    it.each(["command failure", "native replacement", "exit"])(
      "cleans up after %s",
      async (change) => {
        const { session, proc } = await terminal();
        if (change === "command failure")
          proc.request.mockRejectedValueOnce(new Error("Reload denied"));
        const reload = session.reload();
        const rejected = expect(reload).rejects.toThrow();
        if (change === "native replacement")
          proc.emit("bridge_features", {
            ...hello,
            nativeSessionId: "native-b",
            runtimeId: "runtime-b",
          });
        else if (change === "exit") proc.emit("exit", { code: 1, signal: null, requested: false });
        await rejected;
        expect(session.listenerCount("bridge_features")).toBe(0);
        expect(session.listenerCount("exit")).toBe(0);
        expect(proc.request).toHaveBeenCalledTimes(1);
      },
    );
    async function automatic() {
      const f = await terminal();
      Object.assign(f.proc, {
        bridgeConnected: true,
        safeReload: true,
        fingerprint: "0000000000000000",
        helloRuntimeId: hello.runtimeId,
        pid: hello.pid,
      });
      await f.session.configureAgent(configuration);
      const targetFingerprint = currentTerminalFingerprint();
      if (!targetFingerprint) throw new Error("Compiled connector is required for this test");
      return {
        ...f,
        expected: {
          runtimeId: hello.runtimeId,
          nativeSessionId: hello.nativeSessionId,
          bindingId: configuration.bindingId,
          targetFingerprint,
        },
      };
    }
    it("cleans up immediately on explicit deferral", async () => {
      const { session, proc, expected } = await automatic();
      proc.request.mockResolvedValueOnce({ state: "deferred" } as any);
      await expect(session.reloadIfSafe(expected)).resolves.toBe("deferred");
      expect(session.listenerCount("bridge_features")).toBe(0);
      expect(session.listenerCount("exit")).toBe(0);
    });
    it.each(["hello-first", "ack-first"])("verifies the replacement in %s order", async (order) => {
      const { session, proc, expected } = await automatic();
      let ack!: (value: any) => void;
      proc.request.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            ack = resolve;
          }),
      );
      const result = session.reloadIfSafe(expected);
      const replace = () => {
        Object.assign(proc, {
          helloRuntimeId: "runtime-b",
          fingerprint: expected.targetFingerprint,
        });
        proc.emit("capabilities", {});
        proc.emit("bridge_features", { ...hello, runtimeId: "runtime-b" });
      };
      if (order === "hello-first") {
        replace();
        ack({ state: "started" });
      } else {
        ack({ state: "started" });
        await Promise.resolve();
        replace();
      }
      await expect(result).resolves.toBe("updated");
      await expect(session.reloadIfSafe(expected)).resolves.toBe("updated");
      expect(proc.request).toHaveBeenCalledTimes(1);
    });
    it("ignores a same-runtime reconnect and times out without retrying", async () => {
      const { session, proc, expected } = await automatic();
      vi.useFakeTimers();
      proc.request.mockResolvedValueOnce({ state: "started" } as any);
      const result = session.reloadIfSafe(expected);
      const rejected = expect(result).rejects.toMatchObject({ code: "timeout" });
      proc.emit("bridge_features", hello);
      await vi.advanceTimersByTimeAsync(30000);
      await rejected;
      expect(proc.request).toHaveBeenCalledTimes(1);
      expect(session.listenerCount("bridge_features")).toBe(0);
    });
    it.each(["wrong fingerprint", "changed pid", "changed native", "malformed ack"])(
      "rejects %s",
      async (reason) => {
        const { session, proc, expected } = await automatic();
        proc.request.mockResolvedValueOnce({
          state: reason === "malformed ack" ? "other" : "started",
        } as any);
        const result = session.reloadIfSafe(expected);
        const rejected = expect(result).rejects.toThrow();
        if (reason !== "malformed ack") {
          Object.assign(proc, { helloRuntimeId: "runtime-b", fingerprint: "ffffffffffffffff" });
          proc.emit("bridge_features", {
            ...hello,
            runtimeId: "runtime-b",
            pid: reason === "changed pid" ? hello.pid + 1 : hello.pid,
            nativeSessionId: reason === "changed native" ? "other" : hello.nativeSessionId,
          });
        }
        await rejected;
        expect(session.listenerCount("bridge_features")).toBe(0);
      },
    );
    it("refuses an old holder before issuing any reload command", async () => {
      const { session, proc } = await terminal(false);
      await expect(session.reload()).rejects.toMatchObject({ code: "unsupported_capability" });
      expect(proc.request).not.toHaveBeenCalled();
      expect(session.listenerCount("bridge_features")).toBe(0);
    });
  });

  it("passes bridge command options through and rejects disconnected/exited sessions", async () => {
    const { session, proc } = await startSession();
    const args = { humanInputId: "human-b" };
    const options = { timeoutMs: 1234, signal: new AbortController().signal };
    const receipt = { humanInputId: "human-b" };
    proc.bridgeRequest.mockResolvedValueOnce(receipt);
    await expect(session.bridgeRequest("input.human", args, options)).resolves.toBe(receipt);
    expect(proc.bridgeRequest).toHaveBeenCalledExactlyOnceWith("input.human", args, options);
    proc.exited = { code: 0, signal: null, requested: true };
    await expect(session.bridgeRequest("input.human", args)).rejects.toMatchObject({
      code: "host_unreachable",
    });
  });
});
