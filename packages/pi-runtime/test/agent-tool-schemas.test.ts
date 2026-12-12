import { afterEach, describe, expect, it } from "vitest";
import { createAgentChannel } from "../src/bridge/agent-channel.js";
import { registerAgentTools } from "../src/bridge/agent-tools.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

// Assert the schemas handed to Pi, not the separate protocol/Zod argument schemas.
function registeredTools(mode: "rpc" | "terminal") {
  const channel = createAgentChannel({
    send: () => true,
    getContext: () => null,
    appendEntry: () => {},
    mode,
    getCapabilities: () => ({
      agentTools: true,
      messageDelivery: true,
      editorDraftGuard: true,
      toolPolicy: true,
    }),
    policyRequired: false,
  });
  cleanup.push(() => channel.close());
  const tools: any[] = [];
  registerAgentTools({ registerTool: (tool: any) => tools.push(tool) }, channel);
  expect(tools.map((tool) => tool.name)).toEqual([
    "pifi_create_task",
    "pifi_send",
    "pifi_inbox",
    "pifi_peers",
    "pifi_read_session",
    "pifi_start_session",
    "pifi_stop_session",
  ]);
  for (const tool of tools) {
    expect(tool.execute).toHaveLength(5);
    expect(JSON.parse(JSON.stringify(tool.parameters))).toEqual(tool.parameters);
  }
  return Object.fromEntries(tools.map((tool) => [tool.name, tool.parameters]));
}

const boundedId = { type: "string", minLength: 1, maxLength: 200 };

describe.each(["rpc", "terminal"] as const)("registered agent tool JSON schemas (%s)", (mode) => {
  it("requires only the objective and preserves all create bounds/defaults and nullable parent", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_create_task).toEqual({
      type: "object",
      properties: {
        objective: { type: "string", minLength: 1, maxLength: 16000 },
        acceptance: {
          type: "array",
          maxItems: 100,
          items: { type: "string", minLength: 1, maxLength: 2000 },
          default: [],
        },
        dependencies: { type: "array", maxItems: 100, items: boundedId, default: [] },
        parentTaskId: { anyOf: [boundedId, { type: "null" }] },
        hostId: boundedId,
        profileId: boundedId,
        notifyOnFinish: { type: "boolean", default: true },
      },
      required: ["objective"],
      additionalProperties: false,
    });
  });

  it("requires recipient, body and mode, bounds reply identity, and exposes only steer/queue", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_send).toEqual({
      type: "object",
      properties: {
        sessionId: boundedId,
        subject: { type: "string", minLength: 1, maxLength: 100 },
        body: { type: "string", minLength: 1, maxLength: 16000 },
        mode: { type: "string", enum: ["steer", "queue"] },
        replyTo: boundedId,
        awaitReply: { type: "boolean" },
      },
      required: ["sessionId", "subject", "body", "mode"],
      additionalProperties: false,
    });
  });

  it("requires a branch and a prompt to start a session, with fresh/fork and gate choices", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_start_session).toEqual({
      type: "object",
      properties: {
        branch: { type: "string", minLength: 1, maxLength: 200 },
        prompt: { type: "string", minLength: 1, maxLength: 16000 },
        context: { type: "string", enum: ["fresh", "fork"], default: "fresh" },
        base: { type: "string", minLength: 1, maxLength: 200 },
        title: { type: "string", minLength: 1, maxLength: 200 },
        gate: { type: "string", enum: ["none", "checks"], default: "none" },
        model: { type: "string", minLength: 1, maxLength: 200 },
        thinking: {
          type: "string",
          enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
        },
      },
      required: ["branch", "prompt"],
      additionalProperties: false,
    });
  });

  it("stops only a named session, interrupting by default", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_stop_session).toEqual({
      type: "object",
      properties: {
        sessionId: boundedId,
        action: { type: "string", enum: ["interrupt", "close"], default: "interrupt" },
      },
      required: ["sessionId"],
      additionalProperties: false,
    });
  });

  it("keeps inbox pagination optional with integer lower/upper bounds and defaults", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_inbox).toEqual({
      type: "object",
      properties: {
        after: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    });
  });
});

describe.each(["rpc", "terminal"] as const)("project awareness tool schemas (%s)", (mode) => {
  it("takes only all to list peers and bounds a session read", () => {
    const schemas = registeredTools(mode);
    expect(schemas.pifi_peers).toEqual({
      type: "object",
      properties: { all: { type: "boolean" } },
      additionalProperties: false,
    });
    expect(schemas.pifi_read_session).toEqual({
      type: "object",
      properties: {
        sessionId: boundedId,
        limit: { type: "integer", minimum: 1, maximum: 40, default: 12 },
        query: { type: "string", maxLength: 200 },
      },
      required: ["sessionId"],
      additionalProperties: false,
    });
  });
});

describe("the Desk's tools", () => {
  it("registers only the inbox, the overview, the time ledger, session reads and PiFi actions", () => {
    const channel = createAgentChannel({
      send: () => true,
      getContext: () => null,
      appendEntry: () => {},
      mode: "rpc",
      getCapabilities: () => ({
        agentTools: true,
        messageDelivery: true,
        editorDraftGuard: true,
        toolPolicy: true,
      }),
      policyRequired: false,
    });
    cleanup.push(() => channel.close());
    const tools: any[] = [];
    registerAgentTools({ registerTool: (tool: any) => tools.push(tool) }, channel, "overseer");
    expect(tools.map((t) => t.name)).toEqual([
      "pifi_inbox",
      "pifi_overview",
      "pifi_time",
      "pifi_read_session",
      "pifi_act",
    ]);
    const act = tools.find((t) => t.name === "pifi_act");
    expect(act.parameters.required).toEqual(["action"]);
    expect(act.parameters.properties.action.enum).not.toContain("message.send");
  });
});
