import type { LedgerSummary, LedgerTotals } from "@pifi/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { projectInitials } from "../src/components/ui/ProjectAvatar";
import { BreakdownBody } from "../src/features/time/Breakdown";
import { modelGroups } from "../src/features/time/breakdownModels";
import { moneySeries } from "../src/features/time/breakdownSeries";
import { EffortMatrix, effortLayers, modelLayers } from "../src/features/time/cost";
import { NoHosts } from "../src/features/time/Gate";
import { OverviewMobileBody } from "../src/features/time/mobile/OverviewMobile";
import { boundsFor } from "../src/features/time/range";
import { areaPath } from "../src/features/time/timeline/DayChart";
import { angleOf, arcPath, hitDial, polar } from "../src/features/time/timeline/dialGeometry";
import type { TimeState } from "../src/features/time/useTime";
import type { SyncStore } from "../src/sync/store";

const mock = vi.hoisted(() => ({
  state: {
    projects: { p1: { id: "p1", name: "pifi" }, p2: { id: "p2", name: "homelab" } },
    hosts: {},
  } as unknown as SyncStore,
}));
vi.mock("../src/sync/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/store")>()),
  useSyncStore: (selector: (state: SyncStore) => unknown) => selector(mock.state),
}));
vi.mock("../src/app/useBreakpoint", () => ({
  useBreakpoint: () => "desktop",
  useShortViewport: () => false,
}));

const H = 3_600_000;
const totals = (over: Partial<LedgerTotals> = {}): LedgerTotals => ({
  attentionMs: 0,
  estimatedAttentionMs: 0,
  bridgedMs: 0,
  watchingMs: 0,
  agentMs: 0,
  agentWallMs: 0,
  modelMs: 0,
  unattendedAgentMs: 0,
  contendedWaitMs: 0,
  awayWaitMs: 0,
  apiCostUsd: 0,
  subscriptionCostUsd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  runs: 0,
  sessions: 0,
  ...over,
});

const summary = (hosts: string[]): LedgerSummary => ({
  paramsVersion: 1,
  generatedAt: "2026-01-01T00:00:00.000Z",
  coverage: { reportingHostIds: hosts, measuredVisits: 3, estimatedVisits: 1 },
  totals: totals({
    attentionMs: 21 * H + 40 * 60_000,
    agentMs: 96 * H,
    agentWallMs: 34 * H,
    apiCostUsd: 412,
    contendedWaitMs: 7 * H,
  }),
  previous: totals({ attentionMs: 19 * H }),
  groups: [
    {
      key: "p1",
      totals: totals({
        attentionMs: 8 * H,
        agentMs: 38 * H,
        apiCostUsd: 171,
        tokens: { input: 10, output: 10, cacheRead: 80, cacheWrite: 0 },
      }),
    },
    {
      key: "p2",
      totals: totals({
        attentionMs: 2 * H,
        agentMs: 9 * H,
        apiCostUsd: 27,
        contendedWaitMs: H,
        tokens: { input: 500, output: 500, cacheRead: 0, cacheWrite: 0 },
      }),
    },
  ],
  buckets: [],
  mix: { composingMs: 1, reviewingMs: 2, decidingMs: 1, watchingMs: 3, estimatedMs: 0 },
  sittings: { count: 14, medianMs: 72 * 60_000 },
  visits: { count: 312, medianMs: 220_000, sessions: 51 },
  switchesPerHour: 6.3,
  models: [],
  subscription: [],
});

const time = (over: Partial<TimeState> = {}): TimeState =>
  ({
    metric: "attention",
    grouping: "project",
    zoomModel: null,
    kind: "week",
    anchor: new Date(2026, 0, 5),
    estimated: true,
    project: null,
    dialDay: false,
    day: new Date(2026, 0, 5),
    bounds: boundsFor("week", new Date(2026, 0, 5)),
    strip: boundsFor("week", new Date(2026, 0, 5)),
    scopeId: null,
    set: () => {},
    focus: () => {},
    ...over,
  }) as unknown as TimeState;

const render = (hosts: string[], over: Partial<TimeState> = {}) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <BreakdownBody s={summary(hosts)} time={time(over)} />
    </MemoryRouter>,
  );

describe("Time breakdown", () => {
  it("shows the six headline numbers and one row per project", () => {
    const html = render(["h1"]);
    expect(html).toContain("21h 40m");
    expect(html).toContain("96h");
    expect(html).toContain("$412");
    expect(html).toContain("7h 00m");
    expect(html).toContain("2.8");
    expect(html).toContain("4.4");
    expect((html.match(/<tr/g) ?? []).length).toBe(3);
    expect(html).toContain("pifi");
    expect(html).toContain("homelab");
    expect(html).toContain("Wall-clock");
    expect(html).toContain("Tokens");
  });

  it("sorts the projects by the metric picked on the headline numbers", () => {
    const rows = (html: string) =>
      [...html.matchAll(/Focus every view on (\w+)/g)].map((m) => m[1]);
    expect(rows(render(["h1"]))).toEqual(["pifi", "homelab"]);
    const html = render(["h1"], { metric: "waiting" } as Partial<TimeState>);
    expect(rows(html)).toEqual(["homelab", "pifi"]);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Where it went");
    const byTokens = render(["h1"], { metric: "tokens" } as Partial<TimeState>);
    expect(rows(byTokens)).toEqual(["homelab", "pifi"]);
  });

  it("hides Group by for time measures and keeps the projects table", () => {
    const html = render(["h1"], { grouping: "model" } as Partial<TimeState>);
    expect(html).not.toContain("Group by");
    expect((html.match(/<tr/g) ?? []).length).toBe(3);
    expect(html).toContain("Focus every view on");
  });

  it("ignores an opened model that has no tile", () => {
    const html = render(["h1"], {
      metric: "cost",
      grouping: "model",
      zoomModel: "a/nothing",
    } as Partial<TimeState>);
    expect(html).not.toContain("All models");
    expect(html).toContain("Where it went");
  });

  it("shows the model matrix when grouping by model", () => {
    const html = render(["h1"], { metric: "cost", grouping: "model" } as Partial<TimeState>);
    expect(html).toContain("Models \u00d7 effort");
    expect(html).not.toContain("Focus every view on");
  });

  it("explains that no host reports yet", () => {
    const html = render([]);
    expect(html).toContain("No host reports time data yet");
    expect(renderToStaticMarkup(<NoHosts />)).toContain("Hosts report after they update");
  });
});

describe("Time on a phone", () => {
  const phone = (hosts: string[]) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <OverviewMobileBody s={summary(hosts)} waiting={undefined} time={time()} />
      </MemoryRouter>,
    );

  it("shows three numbers that pick the chart, and projects as a list", () => {
    const html = phone(["h1"]);
    for (const t of ["21h 40m", "96h 00m", "7h 00m", "pifi", "homelab", "Waiting on you"]) {
      expect(html).toContain(t);
    }
    expect((html.match(/role="radio"/g) ?? []).length).toBe(3);
    expect(html).not.toContain("<table");
  });

  it("explains that no host reports yet", () => {
    expect(phone([])).toContain("No host reports time data yet");
  });

  it("keeps the top models and folds the rest", () => {
    const base = summary(["h1"]);
    const s = {
      ...base,
      models: ["m1", "m2", "m3", "m4"].map((model) => ({ provider: "a", model })),
      buckets: [{ costByModel: { "a/m1": 4, "a/m2": 3, "a/m3": 2, "a/m4": 1 } }],
    } as unknown as LedgerSummary;
    const layers = modelLayers(s, 3);
    expect(layers.map((l) => l.key)).toEqual(["a/m1", "a/m2", "a/m3", "other"]);
    expect(layers[3]!.values).toEqual([1]);
  });

  it("draws agents above and waiting below the middle line", () => {
    const steps = [
      { at: 0, running: 0, waiting: 0 },
      { at: 50, running: 2, waiting: 1 },
    ];
    expect(areaPath(steps, "running", [0, 100])).toBe("M0 50L0 50L0 50L50 50L50 4L100 4L100 50Z");
    expect(areaPath(steps, "waiting", [0, 100])).toMatch(/L100 96L100 50Z$/);
  });
});

describe("Cost by effort", () => {
  const bucket = (costByEffort: Record<string, number>) => ({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-02T00:00:00.000Z",
    attentionMs: {},
    estimatedAttentionMs: {},
    agentMs: 0,
    agentMsByGroup: {},
    contendedWaitMs: 0,
    apiCostUsd: 0,
    costByModel: {},
    costByEffort,
  });
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };

  it("splits cost by effort, highest effort last", () => {
    const s = {
      ...summary(["h1"]),
      buckets: [bucket({ high: 1, unknown: 2 }), bucket({ low: 3 })],
    };
    const layers = effortLayers(s);
    expect(layers.map((l) => l.key)).toEqual(["low", "high", "unknown"]);
    expect(layers.map((l) => l.label)).toContain("Not recorded");
    expect(effortLayers(summary(["h1"]))).toEqual([]);
  });

  it("draws a model \u00d7 effort matrix with totals", () => {
    const row = (model: string, thinking: string, apiCostUsd: number) => ({
      provider: "a",
      model,
      thinking,
      apiCostUsd,
      calls: 1,
      tokens,
    });
    const s: LedgerSummary = {
      ...summary(["h1"]),
      models: [
        { provider: "a", model: "m1", apiCostUsd: 4, tokens },
        { provider: "a", model: "m2", apiCostUsd: 2, tokens },
      ],
      modelEfforts: [row("m1", "high", 3), row("m1", "low", 1), row("m2", "high", 2)],
    };
    const html = renderToStaticMarkup(
      <EffortMatrix s={s} measure="cost" lit={null} onLit={() => {}} />,
    );
    expect(html).toContain("Models \u00d7 effort");
    for (const t of ["$3.00", "$1.00", "$2.00", "$4.00", "$6.00", "Low", "High", "m1", "m2"]) {
      expect(html).toContain(t);
    }
  });

  const money = (): LedgerSummary => ({
    ...summary(["h1"]),
    models: [
      { provider: "a", model: "m1", apiCostUsd: 4, tokens },
      { provider: "a", model: "m2", apiCostUsd: 2, tokens },
    ],
    modelEfforts: [
      { provider: "a", model: "m1", thinking: "high", apiCostUsd: 3, calls: 1, tokens },
      { provider: "a", model: "m1", thinking: "low", apiCostUsd: 1, calls: 1, tokens },
      { provider: "a", model: "m2", thinking: "high", apiCostUsd: 2, calls: 1, tokens },
    ],
    buckets: [
      {
        ...bucket({}),
        costByModel: { "a/m1": 4, "a/m2": 2 },
        apiCostUsd: 6,
        tokens: { input: 1, output: 1, cacheRead: 8, cacheWrite: 0 },
      },
    ],
  });

  it("pairs cost with tokens in the daily chart", () => {
    const d = moneySeries(money(), { grouping: "project", lit: null, litColor: null });
    expect(d.up[0]!.values).toEqual([6]);
    expect(d.down[0]!.values).toEqual([10]);
    expect(d.downCore!.values).toEqual([8]);
    const m = moneySeries(money(), { grouping: "model", lit: null, litColor: null });
    expect(m.up.map((l) => l.key)).toEqual(["a/m1", "a/m2"]);
  });

  it("groups by model and effort", () => {
    const g = modelGroups(money(), "cost");
    expect(g.map((x) => x.key)).toEqual(["a/m1", "a/m2"]);
    expect(g.map((x) => x.value)).toEqual([4, 2]);
    expect(g[0]!.leaves.map((l) => l.key)).toEqual(["a/m1|high", "a/m1|low"]);
    expect(g[0]!.leaves[0]!.color).toMatch(/^hsl/);
    expect(modelGroups(money(), "tokens").map((x) => x.value)).toEqual([2, 2]);
  });
});

describe("Timeline dial", () => {
  it("puts midnight at the top and noon at the bottom", () => {
    const top = polar(100, 100, 50, angleOf(0, 0, 24));
    expect(top[0]).toBeCloseTo(100);
    expect(top[1]).toBeCloseTo(50);
    const bottom = polar(100, 100, 50, angleOf(12, 0, 24));
    expect(bottom[0]).toBeCloseTo(100);
    expect(bottom[1]).toBeCloseTo(150);
    expect(angleOf(6, 0, 24)).toBeCloseTo(Math.PI / 2);
  });

  it("draws short and long arcs clockwise", () => {
    expect(arcPath(100, 100, 50, 0, Math.PI / 2)).toBe(
      "M100.00 50.00A50.00 50.00 0 0 1 150.00 100.00",
    );
    expect(arcPath(100, 100, 50, 0, Math.PI * 1.5)).toContain(" 0 1 1 ");
  });

  it("finds the ring and time under a point", () => {
    expect(hitDial(100, 30, 100, 100, 40, 10, 7)).toEqual({ ring: 3, frac: 0 });
    const right = hitDial(175, 100, 100, 100, 40, 10, 7)!;
    expect(right.ring).toBe(3);
    expect(right.frac).toBeCloseTo(0.25);
    expect(hitDial(100, 90, 100, 100, 40, 10, 7)).toBeNull();
    expect(hitDial(100, -20, 100, 100, 40, 10, 7)).toBeNull();
  });
});

describe("project initials", () => {
  it("takes the first two words, or the first two letters of one", () => {
    expect(projectInitials("pifi")).toBe("Pi");
    expect(projectInitials("pi-plugins")).toBe("PP");
    expect(projectInitials("effort curves")).toBe("EC");
    expect(projectInitials("InoInk")).toBe("II");
    expect(projectInitials("fieldgoal_forecasting.v2")).toBe("FF");
    expect(projectInitials("x")).toBe("X");
    expect(projectInitials("  ")).toBe("?");
  });
});
