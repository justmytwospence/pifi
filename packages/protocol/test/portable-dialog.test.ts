import { describe, expect, it } from "vitest";
import {
  checkPortableAnswer,
  DEVICE_PROMPT_FEATURE,
  DevicePrompt,
  HostCommand,
  Interaction,
  parsePortableDialog,
  projectHostEvent,
  type UINode,
} from "../src/index.js";

const dialog = (presentation: unknown, extra: Record<string, unknown> = {}) => ({
  version: 1,
  title: "Pick",
  kind: "question",
  display: "dock",
  presentation,
  ...extra,
});

const options = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];
const form = (fields: unknown[]) => ({ t: "form", formId: "f", submitLabel: "Send", fields });
const askForm = form([
  { kind: "select", name: "q0", label: "One", options, allowOther: { label: "Other" } },
  {
    kind: "multiselect",
    name: "q1",
    label: "Many",
    options,
    allowOther: { label: "Other" },
    min: 1,
    max: 2,
    showIf: { field: "q0", values: ["a"] },
  },
  { kind: "text", name: "note", label: "Note" },
]);
const actions = { t: "actions", actions: [{ id: "allow", label: "Allow" }] };

describe("parsePortableDialog", () => {
  it("accepts inert context around one control", () => {
    const raw = dialog(
      {
        t: "section",
        title: undefined,
        children: [
          { t: "markdown", text: "**x**" },
          { t: "code", text: "ls", lang: "sh" },
          { t: "diff", patch: "-a" },
          { t: "facts", items: [{ label: "cwd", value: "/tmp" }] },
          { t: "table", columns: ["a"], rows: [["1"]] },
          { t: "list", items: [{ t: "text", text: "one" }] },
          actions,
        ],
      },
      { toolCallId: "call", devicePrompt: true },
    );
    expect(parsePortableDialog(raw)).toEqual(JSON.parse(JSON.stringify(raw)));
  });

  it.each<[string, unknown]>([
    ["a blank title", dialog(actions, { title: "  " })],
    ["a long title", dialog(actions, { title: "x".repeat(161) })],
    ["an unknown key", dialog(actions, { trusted: true })],
    ["no control", dialog({ t: "text", text: "x" })],
    ["two controls", dialog({ t: "list", items: [actions, actions] })],
    ["a log path", dialog({ t: "list", items: [{ t: "log", path: "/x" }, actions] })],
    ["an unknown node", dialog({ t: "list", items: [{ t: "frame" }, actions] })],
    ["a ref", dialog({ t: "ref", label: "x", ref: { kind: "file", path: "/x" } })],
    ["an effect", dialog({ t: "actions", actions: [{ id: "a", label: "A", insert: "rm" }] })],
    [
      "a disabled action",
      dialog({ t: "actions", actions: [{ id: "a", label: "A", disabled: true }] }),
    ],
    ["no actions", dialog({ t: "actions", actions: [] })],
    ["an empty ID", dialog({ t: "actions", actions: [{ id: " ", label: "A" }] })],
    ["duplicate IDs", dialog({ t: "actions", actions: [actions.actions[0], actions.actions[0]] })],
    ["a reserved ID", dialog(form([{ kind: "text", name: "constructor", label: "x" }]))],
    ["a prototype key", JSON.parse('{"__proto__":{"a":1}}')],
    [
      "a forward condition",
      dialog(
        form([
          { kind: "text", name: "a", label: "x", showIf: { field: "b", values: ["1"] } },
          { kind: "text", name: "b", label: "x" },
        ]),
      ),
    ],
    [
      "a condition on a missing option",
      dialog(
        form([
          { kind: "select", name: "a", label: "x", options },
          { kind: "text", name: "b", label: "x", showIf: { field: "a", values: ["z"] } },
        ]),
      ),
    ],
    [
      "a missing initial option",
      dialog(form([{ kind: "select", name: "a", label: "x", options, initial: "z" }])),
    ],
    [
      "duplicate options",
      dialog(form([{ kind: "select", name: "a", label: "x", options: [options[0], options[0]] }])),
    ],
    ["too much JSON", dialog({ t: "list", items: [{ t: "text", text: "é".repeat(140_000) }] })],
    ["a function", dialog(actions, { toolCallId: () => "x" })],
  ])("rejects %s", (_, raw) => {
    expect(() => parsePortableDialog(raw)).toThrowError(/Invalid portable dialog/);
  });

  it("keeps the UI tree limits", () => {
    let node: UINode = actions;
    for (let i = 0; i < 12; i++) node = { t: "section", children: [node] };
    expect(() => parsePortableDialog(dialog(node))).toThrowError(/deeper than/);
  });
});

describe("checkPortableAnswer", () => {
  const ask = parsePortableDialog(dialog(askForm));
  const values = (v: Record<string, unknown>) => ({ kind: "form", values: v });

  it("returns visible values in field order, including one extra text choice", () => {
    const answer = checkPortableAnswer(ask, values({ note: "", q1: ["a", "mine"], q0: "a" }));
    expect(answer).toEqual(values({ q0: "a", q1: ["a", "mine"], note: "" }));
    expect(Object.keys((answer as { values: object }).values)).toEqual(["q0", "q1", "note"]);
    expect(checkPortableAnswer(ask, values({ q0: { other: "mine" } }))).toEqual(
      values({ q0: { other: "mine" } }),
    );
  });

  it("accepts cancel", () => {
    expect(checkPortableAnswer(ask, { kind: "cancel" })).toEqual({ kind: "cancel" });
  });

  it.each<[string, unknown]>([
    ["a missing choice", values({})],
    ["a fabricated choice", values({ q0: "z" })],
    ["blank free text", values({ q0: { other: " " } })],
    ["an extra key on free text", values({ q0: { other: "x", path: "/x" } })],
    ["a hidden field", values({ q0: "b", q1: ["a"] })],
    ["an unknown field", values({ q0: "b", nope: "x" })],
    ["duplicate picks", values({ q0: "a", q1: ["a", "a"] })],
    ["too few picks", values({ q0: "a", q1: [] })],
    ["too many picks", values({ q0: "a", q1: ["a", "b", "c"] })],
    ["two free texts", values({ q0: "a", q1: ["x", "y"] })],
    ["a list for a select", values({ q0: ["a"] })],
    ["non-text", values({ q0: "b", note: ["x"] })],
    ["another response kind", { kind: "confirm", confirmed: true }],
    ["an extra key", { kind: "cancel", value: "x" }],
    ["a prototype key", JSON.parse('{"kind":"form","values":{"__proto__":"a","q0":"b"}}')],
  ])("rejects %s", (_, raw) => {
    expect(() => checkPortableAnswer(ask, raw)).toThrowError(
      expect.objectContaining({ code: "invalid_request" }),
    );
  });

  it("takes only declared actions and confirmations", () => {
    const act = parsePortableDialog(dialog(actions));
    expect(checkPortableAnswer(act, { kind: "action", actionId: "allow" })).toMatchObject({
      actionId: "allow",
    });
    expect(() => checkPortableAnswer(act, { kind: "action", actionId: "always" })).toThrow();
    const ok = parsePortableDialog(
      dialog({ t: "confirm", message: "?", confirmLabel: "Yes", cancelLabel: "No" }),
    );
    expect(checkPortableAnswer(ok, { kind: "confirm", confirmed: false })).toMatchObject({
      confirmed: false,
    });
    expect(() => checkPortableAnswer(ok, { kind: "action", actionId: "allow" })).toThrow();
  });

  it("does not let free text stand in for text on a select without allowOther", () => {
    const d = parsePortableDialog(
      dialog(form([{ kind: "select", name: "a", label: "A", options }])),
    );
    expect(() => checkPortableAnswer(d, values({ a: { other: "x" } }))).toThrow();
  });
});

describe("devicePrompt", () => {
  const prompt = {
    verificationUri: "https://example.com/device",
    userCode: "ABCD-EFGH",
    expiresAt: "2030-01-01T00:00:00Z",
  };

  it("bounds the private prompt", () => {
    expect(DevicePrompt.parse(prompt)).toEqual(prompt);
    for (const bad of [
      { verificationUri: "http://example.com" },
      { verificationUri: "https://user:pw@example.com" },
      { verificationUri: `https://example.com/${"x".repeat(2048)}` },
      { userCode: "" },
      { userCode: "x".repeat(129) },
      { expiresAt: "soon" },
      { token: "x" },
    ]) {
      expect(DevicePrompt.safeParse({ ...prompt, ...bad }).success).toBe(false);
    }
  });

  it("is read by command and dropped for an older coordinator", () => {
    expect(DEVICE_PROMPT_FEATURE).toBe("devicePrompt.v1");
    const command = {
      type: "session.devicePrompt",
      sessionId: "s",
      interactionId: "i",
      revision: 1,
    };
    expect(HostCommand.parse(command)).toEqual(command);
    const data = Interaction.parse({
      id: "i",
      sessionId: "s",
      revision: 1,
      source: { kind: "extension_ui", method: "editor", piRequestIds: ["r"] },
      adapterId: null,
      devicePrompt: true,
      title: "Sign in",
      presentation: actions,
      state: "pending",
      resolution: null,
      createdAt: "2030-01-01T00:00:00Z",
    });
    expect(data.devicePrompt).toBe(true);
    const event = projectHostEvent({ type: "interaction.updated", data });
    expect(event.data).not.toHaveProperty("devicePrompt");
  });
});
