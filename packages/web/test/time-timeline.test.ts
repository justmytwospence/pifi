import type { LedgerTimeline } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  activeWindow,
  atInstant,
  buildModel,
  concurrency,
  HOUR,
  lanesIn,
  loadMs,
  projectLanes,
  sortLanes,
  windowStats,
} from "../src/features/time/timeline/model";

const T0 = Date.UTC(2026, 0, 5, 0, 0, 0);
const at = (h: number) => new Date(T0 + h * HOUR).toISOString();
const visit = (id: string, sessionKey: string, a: number, b: number, estimated = false) => ({
  id,
  sessionKey,
  from: at(a),
  to: at(b),
  confidence: estimated ? ("estimated" as const) : ("measured" as const),
  endedBy: "idle" as const,
  source: "terminal" as const,
  composingMs: 0,
  reviewingMs: estimated ? 0 : (b - a) * HOUR * 0.5,
  decidingMs: 0,
  watchingMs: estimated ? 0 : (b - a) * HOUR * 0.5,
  inputs: 1,
});
const lane = (
  key: string,
  projectId: string | null,
  segs: [string, number, number][],
  subagent = false,
) => ({
  sessionKey: key,
  sessionId: null,
  title: key,
  projectId,
  hostId: "h",
  subagent,
  segments: segs.map(([state, a, b]) => ({ state: state as "run", from: at(a), to: at(b) })),
  attentionMs: 0,
  agentMs: 0,
  contendedWaitMs: 0,
  apiCostUsd: 0,
  runs: 0,
  visits: 0,
});

const data: LedgerTimeline = {
  from: at(0),
  to: at(24),
  sittings: [{ from: at(9), to: at(11) }],
  bridges: [{ from: at(9.5), to: at(10), projectId: null }],
  visits: [visit("v1", "a", 9, 9.5), visit("v2", "b", 10, 11, true)],
  lanes: [
    lane("a", "p1", [
      ["run", 9, 10],
      ["awaiting", 10, 10.5],
    ]),
    lane("b", "p2", [["run", 9.5, 12]]),
    lane("c", "p1", [["run", 15, 16]], true),
  ],
};
const all = { project: null, subagents: true, onlyVisited: false };

describe("timeline model", () => {
  const m = buildModel(data);

  it("parses lanes and visits and counts only attention, not watching", () => {
    expect(m.lanes).toHaveLength(3);
    expect(m.visits[0]!.attentionShare).toBeCloseTo(0.5);
    expect(m.visits[1]!.attentionShare).toBe(1);
  });

  it("filters lanes by window, project, subagents and visited", () => {
    expect(lanesIn(m, T0, T0 + 24 * HOUR, all).map((l) => l.key)).toEqual(["a", "b", "c"]);
    expect(lanesIn(m, T0, T0 + 24 * HOUR, { ...all, subagents: false }).map((l) => l.key)).toEqual([
      "a",
      "b",
    ]);
    expect(lanesIn(m, T0, T0 + 24 * HOUR, { ...all, project: "p2" }).map((l) => l.key)).toEqual([
      "b",
    ]);
    expect(lanesIn(m, T0, T0 + 24 * HOUR, { ...all, onlyVisited: true }).map((l) => l.key)).toEqual(
      ["a", "b"],
    );
    expect(lanesIn(m, T0 + 14 * HOUR, T0 + 17 * HOUR, all).map((l) => l.key)).toEqual(["c"]);
  });

  it("summarizes a window", () => {
    const lanes = lanesIn(m, T0, T0 + 24 * HOUR, all);
    const s = windowStats(m, lanes, T0 + 9 * HOUR, T0 + 11 * HOUR);
    expect(s.attentionMs).toBeCloseTo(0.25 * HOUR);
    expect(s.estimatedMs).toBeCloseTo(HOUR);
    expect(s.agentMs).toBeCloseTo(2.5 * HOUR);
    expect(s.agentWallMs).toBeCloseTo(2 * HOUR);
    expect(s.contendedWaitMs).toBeCloseTo(0.5 * HOUR);
    expect(s.visits).toBe(2);
    expect(s.switches).toBe(0);
    expect(s.peakRunning).toBe(2);
    expect(s.byProject.map((p) => p.key)).toEqual(["p2", "p1"]);
    expect(s.bridgedMs).toBeCloseTo(0.5 * HOUR);
  });

  it("steps concurrency and reads an instant", () => {
    const lanes = lanesIn(m, T0, T0 + 24 * HOUR, all);
    const c = concurrency(lanes, T0 + 9 * HOUR, T0 + 12 * HOUR);
    expect(c.map((x) => x.running)).toEqual([1, 2, 1, 1, 0]);
    expect(Math.max(...c.map((x) => x.waiting))).toBe(1);
    const i = atInstant(m, lanes, T0 + 9.25 * HOUR);
    expect(i).toMatchObject({ running: 1, waiting: 0, inSitting: true });
    expect(i.visit?.id).toBe("v1");
  });

  it("merges sessions into project lanes and sorts", () => {
    const lanes = lanesIn(m, T0, T0 + 24 * HOUR, all);
    const p = projectLanes(lanes, (k) => k);
    expect(p.find((x) => x.projectKey === "p1")).toMatchObject({ sessions: 2 });
    expect(sortLanes(lanes, "agents", T0, T0 + 24 * HOUR)[0]!.key).toBe("b");
    expect(sortLanes(lanes, "time", T0, T0 + 24 * HOUR).map((l) => l.key)).toEqual(["a", "b", "c"]);
  });

  it("finds the active hours of a day", () => {
    const lanes = lanesIn(m, T0, T0 + 24 * HOUR, { ...all, subagents: false });
    expect(activeWindow(m, lanes, T0, T0 + 24 * HOUR)).toEqual([T0 + 9 * HOUR, T0 + 15 * HOUR]);
  });

  it("weights agent time by the load the coordinator sent and draws work apart from runs", () => {
    const load = (a: number, b: number, agents: number, background: number) => ({
      from: at(a),
      to: at(b),
      agents,
      background,
    });
    const d: LedgerTimeline = {
      ...data,
      lanes: [
        {
          ...lane("w", "p1", [
            ["run", 9, 10],
            ["work", 10, 12],
          ]),
          load: [load(9, 10, 1, 0), load(10, 11, 3, 3), load(11, 12, 1, 1)],
        },
      ],
    };
    const wm = buildModel(d);
    const l = wm.lanes[0]!;
    expect(l.work).toEqual([[T0 + 10 * HOUR, T0 + 12 * HOUR]]);
    expect(loadMs(l.load, T0, T0 + 24 * HOUR)).toBeCloseTo(5 * HOUR);
    const s = windowStats(wm, [l], T0 + 9 * HOUR, T0 + 12 * HOUR);
    expect(s.agentMs).toBeCloseTo(5 * HOUR);
    expect(s.agentWallMs).toBeCloseTo(3 * HOUR);
    expect(s.backgroundMs).toBeCloseTo(4 * HOUR);
    expect(s.peakRunning).toBe(3);
    expect(atInstant(wm, [l], T0 + 10.5 * HOUR).running).toBe(3);
    expect(lanesIn(wm, T0 + 11 * HOUR, T0 + 13 * HOUR, all)).toHaveLength(1);
  });

  it("falls back to the runs as one agent each when no load was sent", () => {
    const l = m.lanes.find((x) => x.key === "a")!;
    expect(l.load).toEqual([{ from: T0 + 9 * HOUR, to: T0 + 10 * HOUR, n: 1, bg: 0 }]);
  });
});
