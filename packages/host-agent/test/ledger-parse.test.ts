import { describe, expect, it } from "vitest";
import { emptyState, feedLine, indexWorkRules } from "../src/ledger/parse.js";

const T = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
let seq = 0;
const id = () => `e${++seq}`;
const header = (ts = T(0)) =>
  JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: ts, cwd: "/w" });
const marker = (ts: string) =>
  JSON.stringify({
    type: "custom",
    customType: "pifi-human-input",
    data: {},
    id: id(),
    parentId: null,
    timestamp: ts,
  });
const user = (ts: string) =>
  JSON.stringify({
    type: "message",
    id: id(),
    parentId: null,
    timestamp: ts,
    message: { role: "user", content: "hi" },
  });
const asst = (ts: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "message",
    id: id(),
    parentId: null,
    timestamp: ts,
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "m",
      stopReason: "stop",
      usage: {
        input: 1,
        output: 5,
        cacheRead: 0,
        cacheWrite: 100,
        cost: { total: 0.5, cacheWrite: 0.4 },
      },
      durationMs: 1000,
      timestamp: Date.parse(ts),
      ...extra,
    },
  });

function run(lines: string[], root: "sessions" | "extra" = "sessions") {
  const state = emptyState();
  const closed = [];
  for (const l of lines) {
    closed.push(...feedLine(state, l, root));
  }
  return { state, closed };
}

describe("feedLine", () => {
  it("marks a marked prompt human and closes the run on stop", () => {
    const { closed, state } = run([header(), marker(T(1)), user(T(2)), asst(T(3))]);
    expect(state.header?.cwd).toBe("/w");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.prompts[0]!.origin).toBe("human");
    expect(closed[0]!.outcome).toBe("settled");
    expect(closed[0]!.endedAt).toBe(T(3));
    expect(state.open).toBeNull();
  });

  it("marks an unmarked prompt after a marker agent, and in extra roots", () => {
    const a = run([header(), marker(T(1)), user(T(2)), asst(T(3)), user(T(4)), asst(T(5))]);
    expect(a.closed[1]!.prompts[0]!.origin).toBe("agent");
    const b = run([header(), user(T(2)), asst(T(3))], "extra");
    expect(b.closed[0]!.prompts[0]!.origin).toBe("agent");
  });

  it("marks prompts in a file with no marker assumed_human", () => {
    const { closed } = run([header(), user(T(2)), asst(T(3))]);
    expect(closed[0]!.prompts[0]!.origin).toBe("assumed_human");
  });

  it("appends a steer to the open run and keeps it open on toolUse", () => {
    const { state, closed } = run([
      header(),
      user(T(1)),
      asst(T(2), { stopReason: "toolUse" }),
      user(T(3)),
    ]);
    expect(closed).toHaveLength(0);
    expect(state.open!.prompts).toHaveLength(2);
    expect(state.open!.outcome).toBe("open");
  });

  it("maps aborted and error", () => {
    const a = run([header(), user(T(1)), asst(T(2), { stopReason: "aborted" })]);
    expect(a.closed[0]!.outcome).toBe("aborted");
    const e = run([header(), user(T(1)), asst(T(2), { stopReason: "error" })]);
    expect(e.closed[0]!.outcome).toBe("error");
  });

  it("opens an agent run from an assistant message with no prompt", () => {
    const { closed } = run([header(), asst(T(9))]);
    expect(closed[0]!.prompts[0]).toEqual({ at: T(9), origin: "agent" });
    expect(closed[0]!.startedAt).toBe(T(9));
  });

  it("sums usage per provider and model and takes firstCall from the first call", () => {
    const { closed } = run([
      header(),
      user(T(1)),
      asst(T(2), { stopReason: "toolUse" }),
      asst(T(3), {
        usage: { input: 2, output: 7, cacheRead: 100, cacheWrite: 0, cost: { total: 0.1 } },
      }),
    ]);
    const r = closed[0]!;
    expect(r.usage).toHaveLength(1);
    expect(r.usage[0]).toMatchObject({
      calls: 2,
      input: 3,
      output: 12,
      cacheRead: 100,
      cacheWrite: 100,
      modelMs: 2000,
    });
    expect(r.usage[0]!.costUsd).toBeCloseTo(0.6);
    expect(r.firstCall).toEqual({ cacheRead: 0, cacheWrite: 100, cacheWriteCostUsd: 0.4 });
    expect(r.outputTokensLast).toBe(7);
  });

  it("tags usage with the thinking level in force and splits rows when it changes", () => {
    const level = (ts: string, thinkingLevel: string) =>
      JSON.stringify({ type: "thinking_level_change", id: id(), timestamp: ts, thinkingLevel });
    const { closed } = run([
      header(),
      level(T(0), "medium"),
      user(T(1)),
      asst(T(2), { stopReason: "toolUse" }),
      level(T(3), "high"),
      asst(T(4)),
    ]);
    expect(closed[0]!.usage.map((u) => u.thinking)).toEqual(["medium", "high"]);
    const none = run([header(), user(T(1)), asst(T(2))]);
    expect(none.closed[0]!.usage[0]).not.toHaveProperty("thinking");
  });

  it("ends a run at its last entry when the file goes quiet for an hour", () => {
    const { closed, state } = run([
      header(),
      user(T(1)),
      asst(T(2), { stopReason: "toolUse" }),
      user(T(2 + 7200)),
    ]);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ outcome: "aborted", endedAt: T(2) });
    expect(state.open!.prompts).toEqual([{ at: T(2 + 7200), origin: "assumed_human" }]);
  });

  it("continues a run through a tool result that comes hours after the tool call", () => {
    const toolResult = (ts: string) =>
      JSON.stringify({
        type: "message",
        id: id(),
        parentId: null,
        timestamp: ts,
        message: { role: "toolResult", toolCallId: "t1", content: [] },
      });
    const { closed, state } = run([
      header(),
      user(T(1)),
      asst(T(2), { stopReason: "toolUse" }),
      toolResult(T(2 + 7200)),
      asst(T(3 + 7200)),
    ]);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ outcome: "settled", startedAt: T(1), endedAt: T(3 + 7200) });
    expect(closed[0]!.usage[0]!.calls).toBe(2);
    expect(state.open).toBeNull();
  });

  it("marks as many following prompts human as markers were queued", () => {
    const { closed } = run([
      header(),
      marker(T(1)),
      marker(T(2)),
      user(T(3)),
      user(T(4)),
      user(T(5)),
      asst(T(6)),
    ]);
    expect(closed[0]!.prompts.map((p) => p.origin)).toEqual(["human", "human", "agent"]);
  });

  it("collects session files that entries point at", () => {
    const ref = (file: unknown) =>
      JSON.stringify({
        type: "custom",
        customType: "anything:run",
        data: { sessionFile: file },
        id: id(),
        timestamp: T(1),
      });
    const { state } = run([
      header(),
      ref("/a/agent/subagents/sessions/x.jsonl"),
      ref("/a/notes.txt"),
      ref(7),
    ]);
    expect(state.refs).toEqual(["/a/agent/subagents/sessions/x.jsonl"]);
  });

  it("handles a very long user line by prefix and ignores malformed JSON", () => {
    const big = JSON.stringify({
      type: "message",
      id: "big",
      parentId: null,
      timestamp: T(1),
      message: { role: "user", content: "x".repeat(300_000) },
    });
    const { state } = run([header(), big, "{not json", asst(T(2), { stopReason: "toolUse" })]);
    expect(state.open!.prompts).toEqual([{ at: T(1), origin: "assumed_human" }]);
  });
});

describe("plugin-declared work", () => {
  const rules = indexWorkRules([
    {
      adapterId: "bg",
      name: "Background jobs",
      customType: "x:task",
      key: "id",
      label: "name",
      startedAt: "startedAt",
      endedAt: "endedAt",
      where: { kind: "job" },
    },
  ]);
  const rec = (n: number, data: Record<string, unknown>, customType = "x:task") =>
    JSON.stringify({
      type: "custom",
      customType,
      id: `w${n}`,
      parentId: null,
      timestamp: T(n),
      data: { id: "j1", name: "build", kind: "job", startedAt: 0, ...data },
    });
  const feed = (lines: string[], r = rules) => {
    const state = emptyState();
    for (const l of lines) feedLine(state, l, "sessions", r);
    return state;
  };

  it("opens an item on the first started record, keeps its key and updates it", () => {
    const state = feed([
      header(),
      rec(1, { startedAt: Date.parse(T(1)) }),
      rec(3, { startedAt: Date.parse(T(1)), name: "build 2" }),
    ]);
    const open = Object.values(state.work!);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      key: `bg/w1@${T(1)}`,
      label: "build 2",
      startedAt: T(1),
      endedAt: null,
      lastAt: T(3),
    });
    expect(state.touchedWork).toHaveLength(1);
    expect(state.touchedWork![0]!.lastAt).toBe(T(3));
  });

  it("closes the item on an end record and ignores later records of it", () => {
    const state = feed([
      header(),
      rec(1, { startedAt: Date.parse(T(1)) }),
      rec(4, { startedAt: Date.parse(T(1)), endedAt: Date.parse(T(4)) }),
      rec(6, { startedAt: Date.parse(T(1)) }),
    ]);
    expect(state.work).toEqual({});
    expect(state.touchedWork).toHaveLength(1);
    expect(state.touchedWork![0]!.endedAt).toBe(T(4));
  });

  it("evicts the oldest open item but preserves its identity for a late close", () => {
    const lines = Array.from({ length: 64 }, (_, i) =>
      rec(i + 1, { id: `j${i}`, startedAt: T(1) }),
    );
    const state = feed([
      ...lines,
      rec(70, { id: "done", startedAt: T(1), endedAt: T(70) }),
      rec(71, { id: "new", startedAt: T(1) }),
      rec(72, { id: "j0", startedAt: T(1), endedAt: T(72) }),
    ]);
    expect(Object.keys(state.work!)).toHaveLength(64);
    expect(state.touchedWork!.find((w) => w.key === `bg/w1@${T(1)}`)?.endedAt).toBe(T(72));
    expect(state.touchedWork!.find((w) => w.key === `bg/w70@${T(70)}`)?.endedAt).toBe(T(70));
  });

  it("reads ISO times too", () => {
    const state = feed([header(), rec(1, { startedAt: T(1), endedAt: T(2) })]);
    expect(state.touchedWork![0]).toMatchObject({ startedAt: T(1), endedAt: T(2) });
  });

  it("skips records that have not started or fail the where clause", () => {
    const state = feed([
      header(),
      rec(1, { startedAt: 0 }),
      rec(2, { startedAt: Date.parse(T(2)), kind: "service" }),
      rec(3, { startedAt: Date.parse(T(3)) }, "other:type"),
    ]);
    expect(state.touchedWork).toBeUndefined();
  });

  it("changes nothing without rules", () => {
    const state = feed([header(), rec(1, { startedAt: Date.parse(T(1)) })], new Map());
    expect(state.work).toBeUndefined();
    expect(state.touchedWork).toBeUndefined();
  });

  it("never resolves a path through __proto__", () => {
    const bad = indexWorkRules([
      {
        adapterId: "bg",
        name: "x",
        customType: "x:task",
        key: "__proto__.id",
        startedAt: "startedAt",
        endedAt: "endedAt",
      },
    ]);
    const state = feed([header(), rec(1, { startedAt: Date.parse(T(1)) })], bad);
    expect(state.touchedWork).toBeUndefined();
  });
});
