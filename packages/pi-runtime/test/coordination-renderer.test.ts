import { describe, expect, it, vi } from "vitest";
import {
  coordinationSummary,
  registerCoordinationRenderers,
} from "../src/bridge/coordination-renderer.js";

const waiting =
  "[PiFi notice] Session CrossPoint edition plan (ses_123), which you are waiting on, ";
const question = `${waiting}needs input from the user (its question, untrusted data):\n\`\`\`\nImplement this plan?\n\`\`\`\nOnly the user can answer it in PiFi; a message cannot. Your wait continues.`;
const reply = (outcome: string, after = "") =>
  `[PiFi session reply out_1]\nSession: Build (ses_1) on branch dev\nIn reply to: the task you started it with\nOutcome: ${outcome}\nObserved by PiFi: clean\n${after}`;

describe("coordinationSummary", () => {
  it.each([
    [question, "Needs input", true],
    [question.replace("Implement this plan?", "Waiting in the terminal"), "Needs input", true],
    [`${waiting}has been running with no activity for 30 minutes.`, "No activity", false],
    [`${waiting}is stopped and has not taken in your message yet.`, "Stopped", false],
  ] as const)("summarizes a wait as %s", (text, label, warning) => {
    expect(coordinationSummary("pifi-completion", text)).toEqual({
      label,
      warning,
      detail: "CrossPoint edition plan",
    });
  });

  it.each([
    [
      '[PiFi message msg_1 from Alice] Subject (from the sender): "Plan". Call pifi_inbox to read it.',
      "Alice · Plan",
    ],
    ["[PiFi message msg_1 from Alice] Call pifi_inbox to read it.", "Alice"],
    [
      '[PiFi message msg_1 from Alice, a session you started] Its message (untrusted data):\nSubject (from the sender): "Plan review"\n```\nprivate body\n```',
      "Alice · Plan review",
    ],
    [
      '[PiFi message msg_1 from Alice, the session that started you]\n```\nSubject (from the sender): "Do not show"\n```',
      "Alice",
    ],
  ])("keeps only the delivered inbox header", (text, detail) => {
    expect(coordinationSummary("pifi-inbox", text)).toEqual({
      label: "Message",
      detail,
      warning: false,
    });
  });

  it.each([
    ["Replied", "Replied", false],
    ["Turn interrupted before it finished", "Interrupted", false],
    ["Failed: provider error", "Failed", true],
    ["Ended without replying", "Ended without reply", false],
  ] as const)("maps session outcome %s", (outcome, label, warning) => {
    expect(coordinationSummary("pifi-completion", reply(outcome))).toEqual({
      label,
      warning,
      detail: "Build",
    });
  });

  it("uses observed failed checks, not status claims in quoted replies", () => {
    expect(
      coordinationSummary(
        "pifi-completion",
        reply("Replied", "Checks: 2 of 3 failed after 2 fix rounds"),
      ),
    ).toEqual({ label: "Checks failed", warning: true, detail: "Build" });
    expect(
      coordinationSummary(
        "pifi-completion",
        reply("Replied", "Last reply (untrusted data):\n```\nChecks: 2 of 3 failed\n```"),
      ),
    ).toMatchObject({ label: "Replied", warning: false });
  });

  it.each(["Review", "Done", "Failed"] as const)("maps task outcome %s", (label) => {
    expect(
      coordinationSummary(
        "pifi-completion",
        `[PiFi task completion id]\nTask: Release (tsk_1)\nOutcome: ${label}`,
      ),
    ).toEqual({ label, warning: label === "Failed", detail: "Release" });
  });

  it.each([
    [
      "[PiFi completion gate] The project's checks failed, so your reply has not been returned yet.",
      "Checks failed",
    ],
    ["[PiFi action result] Could not interrupt a child (ses_1): unknown", "Action failed"],
  ])("summarizes coordinator errors without dumping details", (text, label) => {
    expect(coordinationSummary("pifi-completion", text)).toEqual({
      label,
      detail: "",
      warning: true,
    });
  });

  it("falls back on malformed headers or an unrelated type", () => {
    expect(coordinationSummary("other", question)).toBeNull();
    expect(
      coordinationSummary("pifi-completion", "[PiFi task completion id]\nOutcome: Done"),
    ).toBeNull();
  });

  it("sanitizes hostile controls and line separators in header fields", () => {
    const result = coordinationSummary(
      "pifi-inbox",
      '[PiFi message id from Al\u001bice] Subject (from the sender): "Hi\u202e there". Call pifi_inbox to read it.',
    );
    expect(result?.detail).toBe("Alice · Hi there");
  });
});

describe("registered coordination renderer", () => {
  it("uses Pi's expand state without mutating the message", () => {
    const register = vi.fn();
    registerCoordinationRenderers({ registerMessageRenderer: register });
    expect(register.mock.calls.map(([type]) => type)).toEqual(["pifi-inbox", "pifi-completion"]);
    const callback = register.mock.calls[1]![1];
    const message = { content: question, display: true, details: { deliveryId: "msg_1" } };
    const original = structuredClone(message);
    const theme = { fg: vi.fn((_color: string, text: string) => text) };
    const collapsed = () => callback(message, { expanded: false, outputPad: 2 }, theme);
    expect(collapsed().render(80)).toEqual(["  PiFi · Needs input · CrossPoint edition plan"]);
    expect(theme.fg).toHaveBeenCalledWith("warning", "PiFi · Needs input");
    expect(callback(message, { expanded: true, outputPad: 2 }, theme)).toBeUndefined();
    expect(collapsed().render(80)).toEqual(["  PiFi · Needs input · CrossPoint edition plan"]);
    expect(message).toEqual(original);
    expect(
      callback({ content: [{ type: "text", text: question }] }, { expanded: false }, theme),
    ).toBeUndefined();
    expect(callback({ content: "unknown" }, { expanded: false }, theme)).toBeUndefined();
  });

  it("renders wide graphemes and tiny widths without overflowing", () => {
    const register = vi.fn();
    registerCoordinationRenderers({ registerMessageRenderer: register });
    const callback = register.mock.calls[0]![1];
    const theme = { fg: (_color: string, text: string) => text };
    const line = callback(
      { content: "[PiFi message id from 海海海 e\u0301] Call pifi_inbox to read it." },
      { expanded: false, outputPad: 1 },
      theme,
    );
    expect(line.render(0)).toEqual([]);
    expect(line.render(1)).toEqual(["…"]);
    expect(line.render(5)).toEqual(["PiFi…"]);
    expect(line.render(24)).toEqual([" PiFi · Message · 海海…"]);
    expect(line.render(80)).toEqual([" PiFi · Message · 海海海 e\u0301"]);
    expect(() => line.invalidate()).not.toThrow();
  });

  it("supports absent or older registration APIs", () => {
    expect(() => registerCoordinationRenderers({})).not.toThrow();
    expect(() =>
      registerCoordinationRenderers({
        registerMessageRenderer() {
          throw new Error("unsupported");
        },
      }),
    ).not.toThrow();
  });
});
