import { describe, expect, it } from "vitest";
import { decisionsAnswer, decisionsList } from "../src/commands/decisions.js";
import { stubFetch, testCtx } from "./helpers.js";

const conn = { coordinator: "http://coord", credential: "cred" };
const DECISION = {
  id: "dcn_1",
  requester: { kind: "some_tool", id: "x" },
  title: "Ship v2?",
  choices: [
    { id: "continue", kind: "continue", label: "Ship" },
    { id: "snooze", kind: "snooze", label: "Later" },
  ],
  state: "open",
  snoozedUntil: null,
  createdAt: new Date().toISOString(),
};

describe("decisions", () => {
  it("lists open decisions with their choices", async () => {
    const { fetch } = stubFetch({ "GET /api/decisions": () => ({ decisions: [DECISION] }) });
    const ctx = testCtx(fetch);
    await decisionsList(ctx, conn);
    expect(ctx.lines.join("\n")).toContain("Ship v2?");
    expect(ctx.lines.join("\n")).toContain("continue, snooze");
  });

  it("answers with a choice, and snoozes for some hours", async () => {
    const { fetch, calls } = stubFetch({
      "POST /api/decisions/dcn_1/answer": (c) =>
        (c.body as { choice: string }).choice === "snooze"
          ? { ...DECISION, snoozedUntil: "2030-01-01T00:00:00.000Z" }
          : { ...DECISION, state: "answered" },
    });
    const ctx = testCtx(fetch);
    await decisionsAnswer(ctx, "dcn_1", "continue", conn);
    expect(calls.at(-1)).toMatchObject({ body: { choice: "continue" } });
    await decisionsAnswer(ctx, "dcn_1", "snooze", { ...conn, hours: 4 });
    expect(calls.at(-1)).toMatchObject({ body: { choice: "snooze", hours: 4 } });
    expect(ctx.lines).toEqual([
      'Answered "continue": Ship v2?',
      "Asked again after 2030-01-01T00:00:00.000Z: Ship v2?",
    ]);
  });
});
