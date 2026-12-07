import type { Interaction, TranscriptItem } from "@pifi/protocol";
import { describe, expect, it, vi } from "vitest";
import { answerParts, answerRows } from "../src/features/desk/answer";
import type { StreamBuffer } from "../src/sync/reduce";

const at = "2026-11-01T10:00:00.000Z";
const assistant = (order: number, text: string) =>
  ({
    id: `a${order}`,
    sessionId: "ask",
    order,
    at,
    kind: "assistant",
    data: { text },
  }) as TranscriptItem;
const tool = (order: number, name: string) =>
  ({
    id: `t${order}`,
    sessionId: "ask",
    order,
    at,
    kind: "tool",
    data: { name, toolCallId: "c", status: "ok", args: {}, summary: "", output: "" },
  }) as unknown as TranscriptItem;
const stream = (order: number | null, text: string): StreamBuffer => ({
  sessionId: "ask",
  itemId: "s",
  order,
  text,
  thinking: "",
  toolArgs: "",
  toolOutput: "",
});

describe("answerParts", () => {
  const items = [
    assistant(1, "Old reply"),
    tool(5, "pifi_overview"),
    tool(6, "pifi_read_session"),
    assistant(7, "See [a](/code/s1)"),
  ];

  it("takes only what came after the question", () => {
    const p = answerParts(items, [], 4, "idle");
    expect(p.text).toBe("See [a](/code/s1)");
    expect(p.tools).toEqual(["Read PiFi's state", "Read a session"]);
    expect(p.done).toBe(true);
  });

  it("joins the reply with what is still streaming", () => {
    const p = answerParts([assistant(7, "First")], [stream(8, "second so far")], 4, "running");
    expect(p.text).toBe("First\n\nsecond so far");
    expect(p.streaming).toBe(true);
    expect(p.done).toBe(false);
    expect(answerParts([], [stream(2, "old")], 4, "idle").text).toBe("");
  });

  it("is not done while running, or before any text", () => {
    expect(answerParts(items, [], 4, "running").done).toBe(false);
    expect(answerParts([], [], 4, "idle").done).toBe(false);
    expect(answerParts([tool(5, "other_tool")], [], 4, "idle").tools).toEqual(["other_tool"]);
  });
});

describe("answerRows", () => {
  const go = vi.fn();
  const followUp = vi.fn();
  const done = answerParts(
    [assistant(7, "[a](/code/s1) and [b](/tasks/t1) and [a again](/code/s1) and [x](/board)")],
    [],
    4,
    "idle",
  );
  const pending = [{ id: "int1", title: "Stop the session?" }] as unknown as Interaction[];

  it("offers only the continue rows until the answer is done", () => {
    const rows = answerRows(answerParts([], [], 4, "running"), pending, go, followUp);
    expect(rows.map((r) => r.title)).toEqual(["Ask a follow-up", "Continue in Ask PiFi"]);
  });

  it("opens what the answer links to once, then reviews approvals, then continues", () => {
    const rows = answerRows(done, pending, go, followUp);
    expect(rows.map((r) => r.title)).toEqual([
      "Open a",
      "Open b",
      "Review: Stop the session?",
      "Ask a follow-up",
      "Continue in Ask PiFi",
    ]);
    rows[0]!.run();
    rows[2]!.run();
    rows[4]!.run();
    expect(go.mock.calls.map((c) => c[0])).toEqual(["/code/s1", "/ask?interaction=int1", "/ask"]);
    expect(rows[3]!.keepOpen).toBe(true);
    expect(rows[0]!.keepOpen).toBeUndefined();
  });
});
