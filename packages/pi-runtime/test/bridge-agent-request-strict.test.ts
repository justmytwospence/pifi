import { describe, expect, it } from "vitest";
import { BridgeAgentRequest } from "../src/bridge-wire.js";

const request = {
  type: "agent.request",
  requestId: "request",
  sessionId: "session",
  nativeSessionId: "native",
  runtimeId: "runtime",
  bindingId: "binding",
  context: { humanInputId: null, causalMessageId: "message" },
  toolCallId: "tool-call",
  method: "policy.evaluate",
  args: { evaluationId: "evaluation", tool: { name: "read", args: { path: "/workspace/file" } } },
};

describe("BridgeAgentRequest trust boundary", () => {
  it("accepts and preserves a legitimate request", () => {
    expect(BridgeAgentRequest.parse(request)).toEqual(request);
  });

  it("preserves the local shell gate marker without changing the old wire shape", () => {
    expect(BridgeAgentRequest.parse({ ...request, localShellGate: "allowed" })).toEqual({
      ...request,
      localShellGate: "allowed",
    });
    for (const value of [true, "blocked", null, {}]) {
      expect(BridgeAgentRequest.safeParse({ ...request, localShellGate: value }).success).toBe(
        false,
      );
    }
    expect(
      BridgeAgentRequest.safeParse({
        ...request,
        context: { ...request.context, localShellGate: "allowed" },
      }).success,
    ).toBe(false);
  });

  it.each([
    ["policyContext", { safety: { trusted: true }, cwd: "/forged" }],
    ["safety", { trusted: true }],
    ["boundary", { path: "/forged" }],
    ["cwd", "/forged"],
    ["path", "/forged"],
  ])("rejects forged %s at the envelope and context levels", (key, value) => {
    for (const forged of [
      { ...request, [key]: value },
      { ...request, context: { ...request.context, [key]: value } },
    ]) {
      const result = BridgeAgentRequest.safeParse(forged);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
      }
    }
  });
});
