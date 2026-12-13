import { createHash } from "node:crypto";
import {
  type AgentBindingIdentity,
  type AgentChannel,
  LOCAL_SHELL_GATE_FEATURE,
  obsoleteBinding,
  RECONNECT_GRACE_MS,
  reboundSameRuntime,
} from "./agent-channel.js";
import {
  type AgentToolPreflightOwner,
  agentToolMethod,
  beginAgentToolPreflight,
  clearAgentToolPreflights,
  DuplicateAgentToolPreflightError,
  releaseAgentToolPreflight,
  rememberAgentToolPreflight,
  requireAgentToolPreflight,
  sweepUnclaimedAgentToolPreflights,
  toolArgs,
} from "./tool-preflight.js";

type ToolCall = { toolCallId: string; toolName: string; input: unknown };
type PolicyContext = {
  signal?: AbortSignal;
  isIdle?(): boolean;
  sessionManager?: { getSessionId(): string };
  ui?: { notify(message: string, type?: string): void };
};
type Block = { block: true; reason?: string; terminate?: boolean };
type LocalShellCheck = (event: ToolCall, ctx: PolicyContext) => Promise<unknown>;
type LocalShellResult = { current: () => boolean } | { blocked: Block } | null;
type PolicyPi = {
  events?: { emit(channel: string, data: unknown): void };
  on(
    name: "tool_call",
    handler: (event: ToolCall, ctx: PolicyContext) => Promise<Block | undefined>,
  ): unknown;
  on(name: "cache_warming_decision", handler: () => { action: "stop" }): unknown;
  on(name: "agent_settled", handler: (event: unknown, ctx: PolicyContext) => void): unknown;
  on(name: "session_shutdown", handler: () => void): unknown;
};
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid policy reply.");
  return value as Record<string, unknown>;
}

const LOST = "Policy binding changed or coordinator communication was lost.";
const TIMED_OUT = "Coordinator communication timed out.";

/** A failure to reach the coordinator or host agent in time, not a policy decision. */
function unreachable(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = e?.code;
  const message = typeof e?.message === "string" ? e.message : "";
  return (
    code === "timeout" ||
    code === "host_unreachable" ||
    obsoleteBinding(error) ||
    (code === "conflict" && message === "Policy wait canceled") ||
    message === TIMED_OUT
  );
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value.length) throw new Error("Invalid policy reply.");
  return value;
}

async function checkLocalShell(
  pi: PolicyPi,
  event: ToolCall,
  ctx: PolicyContext,
): Promise<LocalShellResult> {
  let offering = true;
  let invalidOffer = false;
  const offers: LocalShellCheck[] = [];
  try {
    pi.events?.emit("pifi.shell-gate.v1", {
      offer(check: unknown) {
        if (!offering) return;
        if (typeof check === "function") offers.push(check as LocalShellCheck);
        else invalidOffer = true;
      },
    });
  } finally {
    offering = false;
  }
  if (invalidOffer) throw new Error("Invalid local shell gate offer.");
  if (offers.length !== 1) return null;
  const input = JSON.stringify(event.input);
  if (input === undefined) throw new Error("Cannot verify local shell gate input.");
  const name = event.toolName;
  const id = event.toolCallId;
  const native = ctx.sessionManager?.getSessionId();
  const signal = ctx.signal;
  signal?.throwIfAborted();
  let raw: unknown;
  let onAbort: (() => void) | undefined;
  try {
    const check = Promise.resolve().then(() => {
      signal?.throwIfAborted();
      return offers[0]!(event, ctx);
    });
    raw = signal
      ? await Promise.race([
          check,
          new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(new Error("Policy approval canceled."));
            signal.addEventListener("abort", onAbort, { once: true });
          }),
        ])
      : await check;
  } catch (error) {
    throw new Error("Local shell gate could not check this call.", { cause: error });
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
  const result = record(raw);
  if (result.kind === "unavailable") return null;
  if (result.kind === "blocked") {
    const blocked = record(result.result);
    if (
      blocked.block === true &&
      (blocked.reason === undefined || typeof blocked.reason === "string") &&
      (blocked.terminate === undefined || typeof blocked.terminate === "boolean")
    )
      return { blocked: blocked as Block };
  }
  if (result.kind === "allowed" && typeof result.current === "function") {
    const current = result.current as () => unknown;
    return {
      current: () =>
        current() === true &&
        !signal?.aborted &&
        event.toolName === name &&
        event.toolCallId === id &&
        JSON.stringify(event.input) === input &&
        ctx.sessionManager?.getSessionId() === native,
    };
  }
  throw new Error("Invalid local shell gate decision.");
}

/**
 * Install synchronously, before sockets/configuration or prompts. Pi 1.5 awaits tool_call and
 * exposes the streaming abort signal on ctx.signal (including Escape in the terminal).
 * No provider authorization is claimed. These are guardrails: a later trusted extension can
 * mutate tool input after us or override the cache-warming stop decision.
 */
export function installPolicyHooks(pi: PolicyPi, channel: AgentChannel): true {
  if (typeof pi.on !== "function")
    throw new Error("PiFi policies require Pi's awaited tool_call hook API (Pi 1.5).");

  let protectedActionSeen = false;
  pi.on("tool_call", async (event, ctx) => {
    let decisionId: string | null = null;
    let binding: AgentBindingIdentity | null = null;
    let cancelSent = false;
    let owner: AgentToolPreflightOwner | undefined;
    const cancel = () => {
      if (!decisionId || !binding || cancelSent) return;
      cancelSent = true;
      // Cancellation never waits for a disconnected coordinator or reuses the aborted signal.
      void channel
        .request("policy.cancel", { decisionId }, { timeoutMs: 1000, binding })
        .catch(() => {});
    };
    const signal = ctx.signal;
    try {
      const state = channel.snapshot();
      if (state.configuration) {
        const { sessionId, runtimeId, nativeSessionId, bindingId } = state.configuration;
        binding = { sessionId, runtimeId, nativeSessionId, bindingId };
      }
      protectedActionSeen ||= state.policyState === "active" || state.policyState === "lost";
      if (
        !state.policyRequired &&
        !protectedActionSeen &&
        (state.policyState === "initializing" || state.policyState === "unsupported")
      )
        return;

      requireAgentToolPreflight(channel);
      const toolCallId = text(event.toolCallId);
      const name = text(event.toolName);
      const args = toolArgs(event.input);
      const method = agentToolMethod(channel, name);
      if (method) owner = beginAgentToolPreflight(channel, method, toolCallId, args, signal);
      const normalized = JSON.stringify(args);
      const nativeAtStart = ctx.sessionManager?.getSessionId();
      // 30 seconds of silence from a connected coordinator fails closed. A channel that was
      // connected and is reconnecting (a coordinator restart) is waited for up to
      // RECONNECT_GRACE_MS instead, and the 30 seconds start again once it is back.
      let deadline = Date.now() + 30000;
      let seenReconnects = channel.snapshot().reconnects;
      let shellCheck: { bindingId: string; decision: LocalShellResult } | undefined;
      const grace = { reconnectGraceMs: RECONNECT_GRACE_MS };
      signal?.addEventListener("abort", cancel, { once: true });
      // One authorization under the binding in force; a binding replaced by the same Pi
      // reattaching (a host agent restart) starts it again from scratch under the new one.
      const authorize = async (): Promise<Block | undefined> => {
        const configuration = await channel.waitReady({
          require: "policies",
          binding: binding ?? undefined,
          signal,
          timeoutMs: 30000,
          ...grace,
        });
        if (!binding) {
          const { sessionId, runtimeId, nativeSessionId, bindingId } = configuration;
          binding = { sessionId, runtimeId, nativeSessionId, bindingId };
        }
        if (nativeAtStart && nativeAtStart !== binding.nativeSessionId)
          throw new Error("Policy native session changed.");
        protectedActionSeen = true;
        const evaluationId = `pol_${createHash("sha256")
          .update(
            JSON.stringify([binding.sessionId, binding.nativeSessionId, "tool_call", toolCallId]),
          )
          .digest("hex")}`;
        const request = { evaluationId, toolCallId, tool: { name, args } };
        const checkAction = () => {
          if (signal?.aborted) throw new Error("Policy approval canceled.");
          const current = channel.snapshot();
          if (
            !binding ||
            current.policyState !== "active" ||
            current.configuration?.sessionId !== binding.sessionId ||
            current.configuration.runtimeId !== binding.runtimeId ||
            current.configuration.nativeSessionId !== binding.nativeSessionId ||
            current.configuration.bindingId !== binding.bindingId ||
            (ctx.sessionManager && ctx.sessionManager.getSessionId() !== binding.nativeSessionId)
          )
            throw new Error(LOST);
          if (
            event.toolCallId !== toolCallId ||
            event.toolName !== name ||
            JSON.stringify(toolArgs(event.input)) !== normalized
          )
            throw new Error(
              "Tool input changed during policy authorization; the action was blocked.",
            );
        };
        const remaining = () => {
          const reconnects = channel.snapshot().reconnects;
          if (reconnects !== seenReconnects) {
            seenReconnects = reconnects;
            deadline = Date.now() + 30000;
          }
          const ms = deadline - Date.now();
          if (ms <= 0) throw new Error(TIMED_OUT);
          return ms;
        };
        checkAction();
        if (owner) {
          const method = owner.method;
          const peek = record(
            await channel.request(
              "receipt.peek",
              { method, args },
              { toolCallId, signal, binding, timeoutMs: remaining(), ...grace },
            ),
          );
          if (
            (peek.found !== false && peek.found !== true) ||
            Object.keys(peek).length !== (peek.found ? 2 : 1) ||
            (peek.found &&
              (typeof peek.requestHash !== "string" || !/^[a-f0-9]{64}$/.test(peek.requestHash)))
          )
            throw new Error("Invalid tool receipt lookup reply.");
          checkAction();
          if (peek.found) {
            rememberAgentToolPreflight(channel, owner, {
              method,
              toolCallId,
              binding,
              mode: "receipt",
              requestHash: peek.requestHash as string,
            });
            checkAction();
            return;
          }
        }
        if (
          !shellCheck &&
          name === "bash" &&
          configuration.features.includes(LOCAL_SHELL_GATE_FEATURE)
        ) {
          // Reserve the time left for the coordinator, not the time a human takes to answer.
          remaining();
          const started = Date.now();
          const decision = await checkLocalShell(pi, event, ctx);
          shellCheck = { bindingId: binding.bindingId, decision };
          deadline += Date.now() - started;
          if (decision && "blocked" in decision && !signal?.aborted) return decision.blocked;
          checkAction();
        }
        const decision = shellCheck?.decision;
        const localAllowed = decision && "current" in decision;
        const assertLocalCurrent = () => {
          if (!localAllowed) return;
          try {
            if (decision.current()) return;
          } catch (error) {
            throw new Error("Cannot verify local shell gate decision.", { cause: error });
          }
          throw new Error("Local shell gate decision changed; the action was blocked.");
        };
        assertLocalCurrent();
        const evidence =
          localAllowed &&
          shellCheck?.bindingId === binding.bindingId &&
          configuration.features.includes(LOCAL_SHELL_GATE_FEATURE)
            ? { localShellGate: "allowed" as const }
            : {};
        const evaluation = record(
          await channel.request("policy.evaluate", request, {
            ...evidence,
            toolCallId,
            signal,
            binding,
            timeoutMs: remaining(),
            ...grace,
          }),
        );

        if (evaluation.verdict === "DENY") throw new Error(text(evaluation.reason));
        if (evaluation.verdict === "ASK") {
          decisionId = text(evaluation.decisionId);
          text(evaluation.interactionId);
          const url = new URL(text(evaluation.interactionUrl));
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
            throw new Error("Invalid policy approval URL.");
          if (signal?.aborted) throw new Error("Policy approval canceled.");
          ctx.ui?.notify(`Approval required in PiFi: ${evaluation.interactionUrl}`, "warning");
          while (true) {
            // Each successful 25-second long poll is healthy communication. There is no deadline
            // on the human's answer; the channel bounds each communication loss to 30 seconds,
            // or RECONNECT_GRACE_MS while a connected channel reconnects.
            const status = record(
              await channel.request(
                "policy.status",
                { decisionId, waitMs: 25000 },
                { signal, timeoutMs: 30000, binding, ...grace },
              ),
            );
            // This is the whole authorization: successive ASK rules remain pending under the
            // same decisionId. Never treat an individual interaction answer as permission.
            if (status.state === "allowed") break;
            if (status.state === "denied" || status.state === "canceled")
              throw new Error(text(status.reason));
            if (status.state !== "pending") throw new Error("Invalid policy status reply.");
          }
          checkAction();
          assertLocalCurrent();
          // Refresh host proof once after the WHOLE authorization completes. Reuse the exact
          // logical action so the service replays ALLOW without another permission/counter update.
          // A changed authorization must fail closed, not start another ASK/refresh loop.
          const refreshed = record(
            await channel.request("policy.evaluate", request, {
              ...evidence,
              toolCallId,
              signal,
              binding,
              timeoutMs: 30000,
              ...grace,
            }),
          );
          if (refreshed.verdict === "DENY") throw new Error(text(refreshed.reason));
          if (refreshed.verdict === "ASK")
            throw new Error("Policy authorization changed after approval; the action was blocked.");
          if (refreshed.verdict !== "ALLOW") throw new Error("Invalid policy evaluation reply.");
        } else if (evaluation.verdict !== "ALLOW") {
          throw new Error("Invalid policy evaluation reply.");
        }

        checkAction();
        assertLocalCurrent();
        if (owner)
          rememberAgentToolPreflight(channel, owner, {
            method: owner.method,
            toolCallId,
            binding,
            mode: "normal",
          });
      };
      const rebound = async (error: unknown) => {
        if (await reboundSameRuntime(channel, binding, "policies", signal, error))
          return (
            !ctx.sessionManager || ctx.sessionManager.getSessionId() === binding?.nativeSessionId
          );
        // A same-binding reconnect (a coordinator restart) interrupted the check: nothing ran,
        // so check again once the channel is back under that binding.
        if (!(error instanceof Error) || error.message !== LOST || !binding || signal?.aborted)
          return false;
        try {
          await channel.waitReady({
            require: "policies",
            binding,
            signal,
            timeoutMs: 30000,
            ...grace,
          });
          return true;
        } catch {
          return false;
        }
      };
      for (let rebinds = 0; ; rebinds++) {
        try {
          return await authorize();
        } catch (error) {
          if (rebinds >= 3 || !(await rebound(error))) throw error;
          // Nothing ran under the old binding: authorize this exact action again.
          cancel();
          decisionId = null;
          cancelSent = false;
          binding = null;
          deadline = Date.now() + 30000;
          seenReconnects = channel.snapshot().reconnects;
        }
      }
    } catch (error) {
      if (owner) releaseAgentToolPreflight(channel, owner);
      if (error instanceof DuplicateAgentToolPreflightError)
        return { block: true, reason: "Tool preflight is already active", terminate: false };
      cancel();
      if (signal?.aborted)
        return { block: true, terminate: true, reason: "Policy approval canceled." };
      const message = error instanceof Error ? error.message : "Policy enforcement is unavailable.";
      // The call is blocked either way (fail closed). A decision (a DENY, a refused approval, a
      // changed call) ends the run; a coordinator or host agent that could not be reached in
      // time does not, so a restart is not reported as the run ending: the agent sees the
      // block and can try the call again.
      if (unreachable(error))
        return {
          block: true,
          terminate: false,
          reason: `${message.replace(/\.?$/, ".")} PiFi could not check this call with its coordinator, so it did not run; try it again.`,
        };
      return { block: true, terminate: true, reason: message };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  });
  pi.on("agent_settled", (_event, ctx) => {
    // End events cannot identify an invocation. Only a proven final idle retires handoffs
    // abandoned by a later trusted hook, and never an adapter still awaiting its result.
    if (ctx.isIdle?.() === true) sweepUnclaimedAgentToolPreflights(channel);
  });
  pi.on("session_shutdown", () => clearAgentToolPreflights(channel));
  // Synchronous and network-free. Last override wins in Pi; trusted extensions can override us.
  pi.on("cache_warming_decision", () => ({ action: "stop" }));
  return true;
}
