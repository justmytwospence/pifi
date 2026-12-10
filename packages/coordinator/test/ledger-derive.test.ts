import { describe, expect, it } from "vitest";
import {
  type DBlock,
  type DEvidence,
  type DRun,
  type DSession,
  type DWork,
  derive,
  PARAMS_V1,
  returnWaits,
} from "../src/ledger/derive.js";
import { loadPieces, pieceBackground, pieceWeight } from "../src/ledger/intervals.js";

const NOW = 10_000_000;

const sess = (key: string, over: Partial<DSession> = {}): DSession => ({
  key,
  hostId: "h",
  sessionId: null,
  projectId: null,
  title: key,
  subagent: false,
  ...over,
});
const run = (
  sessionKey: string,
  startMs: number,
  endMs: number | null,
  over: Partial<DRun> & { origin?: "human" | "agent" } = {},
): DRun => ({
  sessionKey,
  key: `${sessionKey}@${startMs}`,
  startMs,
  endMs,
  lastMs: endMs ?? startMs,
  outcome: endMs === null ? "open" : "settled",
  prompts: [{ atMs: startMs, origin: over.origin ?? "human" }],
  usage: [],
  firstCall: null,
  outputTokensLast: 0,
  ...over,
});
const focus = (sessionKey: string, at: number, focused: boolean): DEvidence => ({
  sessionKey,
  source: "terminal",
  kind: "focus",
  fromMs: at,
  toMs: at,
  inputs: 0,
  scrolls: 0,
  focused,
});
const active = (
  sessionKey: string,
  from: number,
  to: number,
  inputs = 10,
  scrolls = 0,
): DEvidence => ({
  sessionKey,
  source: "terminal",
  kind: "active",
  fromMs: from,
  toMs: to,
  inputs,
  scrolls,
  focused: null,
});
const go = (o: {
  sessions?: DSession[];
  runs?: DRun[];
  work?: DWork[];
  evidence?: DEvidence[];
  blocks?: DBlock[];
  now?: number;
}) =>
  derive({
    sessions: o.sessions ?? [sess("s")],
    runs: o.runs ?? [],
    work: o.work ?? [],
    evidence: o.evidence ?? [],
    blocks: o.blocks ?? [],
    now: o.now ?? NOW,
  });
const measured = (d: ReturnType<typeof go>) => d.visits.filter((v) => v.confidence === "measured");

describe("visits", () => {
  it("builds a visit from focus and typing and ends it a tail after the last input", () => {
    const d = go({
      evidence: [focus("s", 0, true), active("s", 1000, 20000), focus("s", 60000, false)],
    });
    const [v] = measured(d);
    expect(v).toMatchObject({ from: 0, to: 20000 + PARAMS_V1.tailMs, endedBy: "idle" });
    expect(v!.classes.composing).toEqual([[1000, 20000]]);
  });

  it("cuts a long quiet stretch into two visits", () => {
    const d = go({
      evidence: [focus("s", 0, true), active("s", 1000, 2000), active("s", 500000, 501000)],
    });
    const vs = measured(d);
    expect(vs).toHaveLength(2);
    expect(vs[1]!.from).toBe(500000 - PARAMS_V1.leadMs);
  });

  it("counts a glance with only a focus-in and ends it at the focus-out", () => {
    const d = go({ evidence: [focus("s", 0, true), focus("s", 10000, false)] });
    expect(measured(d)[0]).toMatchObject({ from: 0, to: 10000, endedBy: "focus_out" });
  });

  it("ends a focus-in that nothing closed an idle limit after the session's last evidence", () => {
    const d = go({
      evidence: [focus("s", 0, true), active("s", 1000, 2000)],
      runs: [run("s", 500000, 600000)],
    });
    // The prompt long after is not inside a focused stretch any more: it is estimated.
    expect(measured(d)).toEqual([
      expect.objectContaining({ from: 0, to: 2000 + PARAMS_V1.tailMs }),
    ]);
    expect(d.visits.find((v) => v.to === 500000)?.confidence).toBe("estimated");
  });

  it("drops a measured visit shorter than the minimum", () => {
    const d = go({ evidence: [focus("s", 0, true), focus("s", 1000, false)] });
    expect(measured(d)).toHaveLength(0);
  });

  it("lets the reading allowance bridge a longer pause after a reply", () => {
    const evidence = [focus("s", 1000, true), active("s", 200000, 201000)];
    const withRun = go({
      runs: [run("s", 0, 100, { origin: "agent", outputTokensLast: 500 })],
      evidence,
    });
    expect(measured(withRun)).toHaveLength(1);
    const without = go({ evidence });
    expect(measured(without)).toHaveLength(2);
  });

  it("ends a visit where the next visit on another session begins", () => {
    const d = go({
      sessions: [sess("a"), sess("b")],
      evidence: [focus("a", 0, true), focus("b", 50000, true)],
    });
    const a = measured(d).find((v) => v.sessionKey === "a")!;
    expect(a).toMatchObject({ to: 50000, endedBy: "switch" });
  });

  it("splits a visit into composing, deciding, watching and reviewing", () => {
    const d = go({
      runs: [run("s", 0, 40000, { origin: "agent" })],
      blocks: [{ sessionKey: "s", openedMs: 30000, closedMs: 36000 }],
      evidence: [focus("s", 0, true), active("s", 10000, 20000), focus("s", 60000, false)],
    });
    const v = measured(d)[0]!;
    expect(v.classes.composing).toEqual([[10000, 20000]]);
    expect(v.classes.deciding).toEqual([[30000, 36000]]);
    expect(v.classes.watching).toEqual([
      [0, 10000],
      [20000, 30000],
      [36000, 40000],
    ]);
    expect(v.classes.reviewing).toEqual([[40000, 50000]]);
  });
});

describe("estimated visits", () => {
  it("starts at most five minutes before a prompt with no neighbours", () => {
    const d = go({ runs: [run("s", 1_000_000, 1_050_000)] });
    expect(d.visits).toHaveLength(1);
    expect(d.visits[0]).toMatchObject({ confidence: "estimated", from: 700_000, to: 1_000_000 });
  });

  it("starts at the previous prompt on any session", () => {
    const d = go({
      sessions: [sess("s"), sess("o")],
      runs: [run("s", 1_000_000, 1_050_000), run("o", 900_000, 950_000)],
    });
    const s = d.visits.find((v) => v.sessionKey === "s")!;
    expect(s).toMatchObject({ from: 900_000, to: 1_000_000 });
    expect(d.visits.find((v) => v.sessionKey === "o")).toMatchObject({
      from: 600_000,
      to: 900_000,
    });
  });

  it("adds none for a prompt next to a measured visit", () => {
    const d = go({
      runs: [run("s", 1_000_000, 1_050_000)],
      evidence: [focus("s", 995_000, true), focus("s", 1_020_000, false)],
    });
    expect(d.visits.every((v) => v.confidence === "measured")).toBe(true);
  });
});

describe("sittings and bridges", () => {
  const ev = (k: string, a: number) => [focus(k, a, true), focus(k, a + 10000, false)];
  it("joins close visits into one sitting with a bridge", () => {
    const d = go({
      sessions: [sess("a", { projectId: "p" }), sess("b", { projectId: "p" })],
      evidence: [...ev("a", 0), ...ev("b", 70000)],
    });
    expect(d.sittings).toEqual([[0, 80000]]);
    expect(d.bridges).toEqual([{ from: 10000, to: 70000, projectId: "p" }]);
  });
  it("leaves the bridge unassigned across projects and splits sittings after five minutes", () => {
    const d = go({
      sessions: [sess("a", { projectId: "p" }), sess("b", { projectId: "q" }), sess("c")],
      evidence: [...ev("a", 0), ...ev("b", 70000), ...ev("c", 1_000_000)],
    });
    expect(d.bridges[0]!.projectId).toBeNull();
    expect(d.sittings).toEqual([
      [0, 80000],
      [1_000_000, 1_010_000],
    ]);
  });
});

describe("waits", () => {
  it("ends an awaiting wait at the first measured visit and parks the session after", () => {
    const d = go({
      runs: [run("s", 0, 100000, { origin: "agent" })],
      evidence: [focus("s", 500000, true), focus("s", 520000, false)],
    });
    expect(d.waits).toHaveLength(1);
    expect(d.waits[0]).toMatchObject({
      kind: "awaiting",
      from: 100000,
      to: 500000,
      endedBy: "visit",
      returnMs: 400000,
    });
    expect(d.segments.get("s")!.some((x) => x.state === "parked" && x.from === 520000)).toBe(true);
  });

  it("ends a wait at the next prompt when nobody looked, then leaves the last one open", () => {
    const d = go({
      runs: [run("s", 0, 100000), run("s", 300000, 350000)],
      now: 1_000_000,
    });
    expect(d.waits.map((w) => [w.from, w.to, w.endedBy])).toEqual([
      [100000, 300000, "prompt"],
      [350000, 1_000_000, "open"],
    ]);
  });

  it("counts a wait for at most half an hour, then parks the session", () => {
    const d = go({
      runs: [run("s", 0, 100000), run("s", 10_000_000, 10_050_000)],
      now: 20_000_000,
    });
    const w = d.waits[0]!;
    expect(w).toMatchObject({
      from: 100000,
      to: 100000 + PARAMS_V1.waitCapMs,
      endedBy: "prompt",
      returnMs: 9_900_000,
    });
    expect(
      d.segments
        .get("s")!
        .some((x) => x.state === "parked" && x.from === w.to && x.to === 10_000_000),
    ).toBe(true);
  });

  it("reports a wait nobody returned to for two weeks as abandoned, and still caps it", () => {
    const d = go({ runs: [run("s", 0, 100)], now: 20 * 86_400_000 });
    expect(d.waits).toHaveLength(1);
    expect(d.waits[0]).toMatchObject({ to: 100 + PARAMS_V1.waitCapMs, endedBy: "close" });
    expect(d.abandoned).toEqual([{ sessionKey: "s", at: 100 }]);
  });

  it("is not a wait when the agent was started by another agent", () => {
    const d = go({
      runs: [run("s", 0, 100000), run("s", 200000, 250000, { origin: "agent" })],
      now: 400000,
    });
    expect(d.waits.filter((w) => w.from === 100000)).toHaveLength(0);
    expect(
      d.segments
        .get("s")!
        .some((x) => x.state === "machine" && x.from === 100000 && x.to === 200000),
    ).toBe(true);
  });

  it("makes blocked waits from a dialog, paused by a visit", () => {
    const d = go({
      runs: [run("s", 0, 100000, { origin: "agent" })],
      blocks: [{ sessionKey: "s", openedMs: 10000, closedMs: 50000 }],
      evidence: [focus("s", 20000, true), focus("s", 30000, false)],
    });
    const blocked = d.waits.filter((w) => w.kind === "blocked");
    expect(blocked.map((w) => [w.from, w.to])).toEqual([
      [10000, 20000],
      [30000, 50000],
    ]);
    expect(blocked[0]!.returnMs).toBe(10000);
  });

  it("charges the cache write only after an observed miss past five minutes", () => {
    const next = run("s", 600000, 650000, {
      firstCall: { cacheRead: 0, cacheWrite: 5000, cacheWriteCostUsd: 0.7 },
    });
    const d = go({ runs: [run("s", 0, 100000), next], now: 700000 });
    expect(d.waits[0]!.cacheCostUsd).toBe(0.7);
    const hit = run("s", 600000, 650000, {
      firstCall: { cacheRead: 4000, cacheWrite: 10, cacheWriteCostUsd: 0.1 },
    });
    expect(go({ runs: [run("s", 0, 100000), hit], now: 700000 }).waits[0]!.cacheCostUsd).toBe(0);
  });

  it("takes return statistics only over waits that began in a sitting and took time", () => {
    const d = go({
      sessions: [sess("s"), sess("b"), sess("z"), sess("y")],
      runs: [
        // Settles while the owner is on another session, who comes back 200 s later.
        run("s", 0, 100000, { origin: "agent" }),
        // Settles while the owner is looking at it: no return at all.
        run("y", 0, 120000, { origin: "agent" }),
        // Settles hours before anyone is at the desk.
        run("z", 0, 5000, { origin: "agent" }),
      ],
      evidence: [
        focus("b", 50000, true),
        focus("b", 100500, false),
        focus("y", 101000, true),
        focus("y", 140000, false),
        focus("s", 300000, true),
        focus("s", 320000, false),
        focus("z", 400000, true),
        focus("z", 420000, false),
      ],
      now: 1_000_000,
    });
    const byKey = (k: string) => d.waits.find((w) => w.sessionKey === k && w.kind === "awaiting")!;
    expect(byKey("y").returnMs).toBe(0);
    expect(byKey("s").returnMs).toBe(200000);
    expect(byKey("z").returnMs).toBe(395000);
    expect(d.sittings.some(([a, b]) => a <= 5000 && 5000 < b)).toBe(false);
    expect(returnWaits(d.waits, d.sittings).map((w) => w.sessionKey)).toEqual(["s"]);
  });

  it("makes no waits for a subagent session", () => {
    const d = go({
      sessions: [sess("s", { subagent: true })],
      runs: [run("s", 0, 100000)],
      now: 500000,
    });
    expect(d.waits).toHaveLength(0);
  });

  it("does not treat a run that is still going as waiting", () => {
    const d = go({ runs: [run("s", 0, null, { lastMs: NOW - 1000 })] });
    expect(d.waits).toHaveLength(0);
  });
});

const job = (
  startMs: number,
  endMs: number | null,
  over: Partial<DWork> = {},
  sessionKey = "s",
): DWork => ({
  sessionKey,
  key: `j${startMs}`,
  source: "bg",
  sourceLabel: "Background jobs",
  label: "build",
  startMs,
  endMs,
  lastMs: endMs ?? startMs,
  ...over,
});

describe("agent load", () => {
  // Pieces split wherever anything starts or ends; join neighbours that weigh the same.
  const weight = (rs: [number, number][], ws: [number, number][]) => {
    const out: number[][] = [];
    for (const p of loadPieces(
      rs,
      ws.map(([from, to]) => ({ from, to, source: "Background jobs" })),
    )) {
      const last = out[out.length - 1];
      if (last && last[1] === p.from && last[2] === pieceWeight(p)) last[1] = p.to;
      else out.push([p.from, p.to, pieceWeight(p)]);
    }
    return out;
  };

  it("counts the larger of the turn and the running jobs", () => {
    expect(weight([[0, 100]], [[20, 60]])).toEqual([[0, 100, 1]]);
    expect(
      weight(
        [[0, 100]],
        [
          [10, 90],
          [20, 80],
          [30, 70],
        ],
      ),
    ).toEqual([
      [0, 20, 1],
      [20, 30, 2],
      [30, 70, 3],
      [70, 80, 2],
      [80, 100, 1],
    ]);
    expect(
      weight(
        [],
        [
          [0, 100],
          [50, 150],
        ],
      ),
    ).toEqual([
      [0, 50, 1],
      [50, 100, 2],
      [100, 150, 1],
    ]);
  });

  it("splits the part jobs added by source", () => {
    const [p] = loadPieces(
      [],
      [
        { from: 0, to: 10, source: "A" },
        { from: 0, to: 10, source: "A" },
        { from: 0, to: 10, source: "B" },
      ],
    );
    expect(pieceBackground(p!, 10)).toEqual({ A: 20, B: 10 });
    const [q] = loadPieces([[0, 10]], [{ from: 0, to: 10, source: "A" }]);
    expect(pieceBackground(q!, 10)).toEqual({});
  });
});

describe("declared work in derive", () => {
  it("shows work after a turn that ended with a job running, then machine time to an agent run", () => {
    const d = go({
      runs: [run("s", 0, 100_000), run("s", 400_000, 450_000, { origin: "agent" })],
      work: [job(50_000, 300_000)],
    });
    const seg = d.segments
      .get("s")!
      .filter((x) => x.state === "work" || x.state === "machine")
      .map((x) => [x.state, x.from, x.to]);
    expect(seg).toEqual([
      ["work", 100_000, 300_000],
      ["machine", 300_000, 400_000],
    ]);
    expect(d.waits.filter((w) => w.from < 400_000)).toHaveLength(0);
  });

  it("starts the wait when the job ends, not when the turn does", () => {
    const d = go({
      runs: [run("s", 0, 100_000), run("s", 700_000, 750_000)],
      work: [job(50_000, 300_000)],
      now: 2_000_000,
    });
    expect(d.waits[0]).toMatchObject({
      from: 300_000,
      to: 700_000,
      endedBy: "prompt",
      returnMs: 400_000,
    });
  });

  it("makes no wait for a job that runs to the next prompt", () => {
    const d = go({
      runs: [run("s", 0, 100_000), run("s", 400_000, 450_000)],
      work: [job(50_000, 500_000)],
      now: 2_000_000,
    });
    expect(d.waits.filter((w) => w.from < 400_000)).toHaveLength(0);
  });

  it("stops counting an open item six hours after its last record", () => {
    const d = go({
      runs: [],
      work: [job(1_000, null, { lastMs: 2_000 })],
      now: 100_000_000,
    });
    const ws = d.loadBy.get("s")!;
    expect(ws).toHaveLength(1);
    expect(ws[0]!.to).toBe(2_000 + PARAMS_V1.openWorkMaxMs);
    const live = go({ runs: [], work: [job(1_000, null, { lastMs: 9_000_000 })], now: 9_500_000 });
    expect(live.loadBy.get("s")![0]!.to).toBe(9_500_000);
  });
});
