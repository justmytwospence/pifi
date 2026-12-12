// @module-tag slow
import type {
  Interaction,
  LedgerFacts,
  LedgerSummary,
  LedgerTimeline,
  LedgerWaiting,
} from "@pifi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

let t: TestCoordinator | undefined;
let host: FakeHost | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
  await t?.cleanup();
  t = undefined;
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function seed() {
  t = await startCoordinator();
  const base = Math.floor(t.clock.now / DAY) * DAY - 3 * DAY;
  const at = (ms: number) => new Date(base + ms).toISOString();
  const usage = (cost: number, thinking?: string) => [
    {
      provider: "anthropic",
      model: "m",
      calls: 1,
      input: 10,
      output: 20,
      cacheRead: 100,
      cacheWrite: 5,
      costUsd: cost,
      modelMs: 1000,
      ...(thinking ? { thinking } : {}),
    },
  ];
  const mk = (native: string, cwd: string, start: number, cost: number): LedgerFacts => ({
    v: 1,
    sessions: [
      {
        nativeSessionId: native,
        sessionFile: `/f/${native}.jsonl`,
        cwd,
        startedAt: at(start),
        parentSessionFile: null,
        root: "sessions",
        name: native,
        runs: [
          {
            key: `${native}-r`,
            startedAt: at(start),
            endedAt: at(start + 600_000),
            lastAt: at(start + 600_000),
            outcome: "settled",
            prompts: [{ at: at(start), origin: "human" }],
            usage: usage(cost, native === "B" ? "high" : undefined),
            firstCall: null,
            outputTokensLast: 0,
          },
        ],
      },
    ],
  });
  const ledger = t.c.ctx.ledger;
  const byCwd = (_h: string, cwd: string) => ({
    sessionId: null,
    projectId: cwd === "/a" ? "p1" : "p2",
  });
  ledger.rows.ingestFacts("h1", mk("A", "/a", HOUR, 2), byCwd);
  ledger.rows.ingestFacts("h1", mk("B", "/b", 3 * HOUR, 1), byCwd);
  const bounds = `${at(0)},${at(DAY)}`;
  return { t, base, at, bounds, mk, byCwd };
}

const get = async <T>(path: string): Promise<{ status: number; body: T }> => {
  const r = await t!.admin("GET", path);
  return { status: r.status, body: r.body as T };
};

describe("ledger routes", () => {
  it("summarizes two projects with hand-computed totals", async () => {
    const { bounds } = await seed();
    const { status, body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    expect(status).toBe(200);
    expect(body.totals.runs).toBe(2);
    expect(body.totals.apiCostUsd).toBeCloseTo(3);
    expect(body.totals.agentMs).toBe(1_200_000);
    expect(body.totals.estimatedAttentionMs).toBe(600_000);
    expect(body.totals.attentionMs).toBe(0);
    expect(body.groups.map((g) => g.key).sort()).toEqual(["p1", "p2"]);
    expect(body.coverage.reportingHostIds).toEqual(["h1"]);
    expect(body.sittings.count).toBe(2);
    const bucket = body.buckets[0]!;
    expect(bucket.agentMsByGroup).toEqual({ p1: 600_000, p2: 600_000 });
    expect(bucket.contendedWaitMs).toBeGreaterThanOrEqual(0);
    const one = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}&project=p2`,
    );
    expect(one.body.groups.map((g) => g.key)).toEqual(["p2"]);
    expect(one.body.totals.apiCostUsd).toBeCloseTo(1);
  });

  it("counts overlapping runs once in a bucket's wall-clock", async () => {
    const { bounds, mk, byCwd } = await seed();
    // A second run in p1 starts five minutes into the first.
    t!.c.ctx.ledger.rows.ingestFacts("h1", mk("C", "/a", HOUR + 300_000, 1), byCwd);
    const { body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    const bucket = body.buckets[0]!;
    expect(bucket.agentMs).toBe(1_800_000);
    expect(bucket.agentWallMs).toBe(1_500_000);
    expect(bucket.agentWallMsByGroup).toEqual({ p1: 900_000, p2: 600_000 });
  });

  it("splits cost by thinking level", async () => {
    const { bounds } = await seed();
    const { body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    const byEffort = body.buckets[0]!.costByEffort!;
    expect(byEffort.unknown).toBeCloseTo(2);
    expect(byEffort.high).toBeCloseTo(1);
    const rows = body.modelEfforts!;
    expect(rows.find((r) => r.thinking === "high")).toMatchObject({ model: "m", calls: 1 });
    expect(rows.find((r) => r.thinking === "high")!.apiCostUsd).toBeCloseTo(1);
    expect(rows.find((r) => r.thinking === "unknown")!.apiCostUsd).toBeCloseTo(2);
  });

  it("filters groups by scope but keeps sittings from all work", async () => {
    const { bounds, base } = await seed();
    const now = t!.c.store.nowIso();
    t!.c.store.putScope({
      id: "scp_1",
      name: "one",
      mode: "all",
      projectIds: ["p1"],
      hostIds: null,
      sessionIds: [],
      source: null,
      createdAt: now,
      updatedAt: now,
    });
    const { body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}&scope=scp_1`,
    );
    expect(body.groups.map((g) => g.key)).toEqual(["p1"]);
    expect(body.totals.apiCostUsd).toBeCloseTo(2);
    expect(body.sittings.count).toBe(2);
    t!.c.store.putScope({
      id: "scp_2",
      name: "pins",
      mode: "pinned",
      projectIds: null,
      hostIds: null,
      sessionIds: [],
      source: null,
      createdAt: now,
      updatedAt: now,
    });
    const pinned = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}&scope=scp_2`,
    );
    expect(pinned.body.totals.runs).toBe(0);
    void base;
  });

  it("rejects invalid bounds and an unknown scope", async () => {
    const { at } = await seed();
    expect((await get("/api/ledger/summary?bounds=nonsense")).status).toBe(400);
    expect(
      (await get(`/api/ledger/summary?bounds=${encodeURIComponent(`${at(DAY)},${at(0)}`)}`)).status,
    ).toBe(400);
    expect(
      (
        await get(
          `/api/ledger/summary?bounds=${encodeURIComponent(`${at(0)},${at(DAY)}`)}&scope=nope`,
        )
      ).status,
    ).toBe(400);
  });

  it("changes the subscription share when a plan fee is set", async () => {
    const { bounds } = await seed();
    const before = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    expect(before.body.totals.subscriptionCostUsd).toBe(0);
    const put = await t!.admin("PUT", "/api/settings/ledger", { planFees: { anthropic: 30.4375 } });
    expect(put.body).toEqual({ planFees: { anthropic: 30.4375 }, providers: ["anthropic"] });
    expect((await get("/api/settings/ledger")).body).toEqual({
      planFees: { anthropic: 30.4375 },
      providers: ["anthropic"],
    });
    const after = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    expect(after.body.totals.subscriptionCostUsd).toBeCloseTo(1);
    const a = after.body.groups.find((g) => g.key === "p1")!;
    expect(a.totals.subscriptionCostUsd).toBeCloseTo(2 / 3);
  });

  it("splits cost and tokens per project in each day, and lists session tokens", async () => {
    const { bounds, at } = await seed();
    const { body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    const b = body.buckets[0]!;
    expect(b.costByGroup!.p1).toBeCloseTo(2);
    expect(b.costByGroup!.p2).toBeCloseTo(1);
    expect(b.tokens).toEqual({ input: 20, output: 40, cacheRead: 200, cacheWrite: 10 });
    expect(b.tokensByGroup).toEqual({ p1: 135, p2: 135 });
    expect(b.tokensByModel).toEqual({ "anthropic/m": 270 });
    const s = await get<{ sessions: { tokens?: { cacheRead: number } }[] }>(
      `/api/ledger/sessions?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(DAY))}`,
    );
    expect(s.body.sessions).toHaveLength(2);
    for (const r of s.body.sessions) expect(r.tokens!.cacheRead).toBe(100);
  });

  it("lists sessions and caps waits at half an hour", async () => {
    const { bounds, at } = await seed();
    const s = await get<{ sessions: { title: string; projectId: string }[] }>(
      `/api/ledger/sessions?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(DAY))}&project=p2`,
    );
    expect(s.body.sessions.map((x) => x.title)).toEqual(["B"]);
    const w = await get<LedgerWaiting>(`/api/ledger/waiting?bounds=${encodeURIComponent(bounds)}`);
    // Nobody went back for three days: each wait counts its first half hour, then the session is parked.
    expect(w.body.totals.open).toBe(0);
    expect(w.body.totals.contendedMs + w.body.totals.awayMs).toBe(2 * 30 * 60_000);
    expect(w.body.histogram.awaiting).toHaveLength(7);
  });

  it("serves a timeline with lanes for up to a week", async () => {
    const { at } = await seed();
    const ok = await get<{ lanes: unknown[] }>(
      `/api/ledger/timeline?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(12 * HOUR))}`,
    );
    expect(ok.status).toBe(200);
    expect(ok.body.lanes).toHaveLength(2);
    const week = await get(
      `/api/ledger/timeline?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(7 * DAY))}`,
    );
    expect(week.status).toBe(200);
    expect(
      (
        await get(
          `/api/ledger/timeline?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(9 * DAY))}`,
        )
      ).status,
    ).toBe(400);
  });

  it("derives once for the requests of one range", async () => {
    const { bounds, at } = await seed();
    const load = vi.spyOn(t!.c.ctx.ledger.rows, "load");
    const q = `bounds=${encodeURIComponent(bounds)}`;
    const span = `from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(DAY))}`;
    await get(`/api/ledger/summary?${q}`);
    await get(`/api/ledger/waiting?${q}`);
    await get(`/api/ledger/sessions?${span}&project=p1`);
    await get(`/api/ledger/timeline?${span}`);
    await get(`/api/ledger/summary?${q}&project=p2`);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("rebuilds after a minute even when nothing was written", async () => {
    const { bounds } = await seed();
    const load = vi.spyOn(t!.c.ctx.ledger.rows, "load");
    const q = `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`;
    await get(q);
    t!.clock.advance(30_000);
    await get(q);
    expect(load).toHaveBeenCalledTimes(1);
    t!.clock.advance(31_000);
    await get(q);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("closes a dialog block answered from the web app, even when the host echo is identical", async () => {
    t = await startCoordinator();
    const creds = await enrollHost(t);
    host = await FakeHost.connect(t, creds);
    await host.event("session.updated", hostSession("ses_d", { runtime: "waiting_input" }));
    const opened: Interaction = {
      id: "int_d",
      sessionId: "ses_d",
      revision: 1,
      source: { kind: "extension_ui", method: "confirm", piRequestIds: ["pi-1"] },
      adapterId: null,
      title: "Proceed?",
      presentation: { t: "confirm", message: "Proceed?", confirmLabel: "Yes", cancelLabel: "No" },
      state: "pending",
      resolution: null,
      createdAt: t.c.store.nowIso(),
    } as Interaction;
    await host.event("interaction.updated", opened);
    const block = () =>
      t!.c.store.db
        .prepare("SELECT closed_at, state FROM ledger_blocks WHERE interaction_id = 'int_d'")
        .get() as { closed_at: string | null; state: string } | undefined;
    expect(block()).toEqual({ closed_at: null, state: "pending" });
    const resolved: Interaction = {
      ...opened,
      revision: 2,
      state: "resolved",
      resolution: { by: "dev", summary: "Yes", at: t.c.store.nowIso() },
    };
    host.handler = async (cmd) =>
      cmd.type === "session.answer" ? { status: "answered", interaction: resolved } : null;
    const r = await t.admin("POST", "/api/interactions/int_d/answer", {
      revision: 1,
      response: { kind: "confirm", confirmed: true },
    });
    expect(r.status).toBe(200);
    await host.event("interaction.updated", resolved);
    expect(block()).toEqual({ closed_at: resolved.resolution!.at, state: "resolved" });
  });

  it("repairs cached historical attribution after a checkout is associated", async () => {
    const { t: tc, bounds, mk } = await seed();
    const ledger = tc.c.ctx.ledger;
    ledger.rows.ingestFacts("h1", mk("late", "/late/sub", 7 * HOUR, 3), () => ({
      sessionId: null,
      projectId: null,
    }));
    const url = `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`;
    const before = (await get<LedgerSummary>(url)).body;
    expect(before.groups.find((g) => g.key === "p3")).toBeUndefined();
    tc.c.store.putCheckout({
      id: "chk_late",
      projectId: "p3",
      hostId: "h1",
      path: "/late",
      commonDir: "/late/.git",
      defaultBranch: "main",
      createdAt: tc.c.store.nowIso(),
    });
    ledger.invalidateAttribution("h1");
    ledger.resolveKnownPaths();
    const after = (await get<LedgerSummary>(url)).body;
    expect(after.groups.find((g) => g.key === "p3")?.totals.apiCostUsd).toBe(3);
    expect(after.totals).toEqual(before.totals);
  });

  it("prefers a linked session's explicit project to the stored path attribution", async () => {
    const { t: tc, bounds, mk } = await seed();
    const creds = await enrollHost(tc);
    host = await FakeHost.connect(tc, creds);
    await host.event("session.updated", hostSession("ses_assigned", { cwd: "/old-path" }));
    tc.c.store.putSession({ ...tc.c.store.sessions.require("ses_assigned"), projectId: "p3" });
    tc.c.ctx.ledger.rows.ingestFacts(
      creds.hostId,
      mk("assigned", "/old-path", 7 * HOUR, 4),
      () => ({
        sessionId: "ses_assigned",
        projectId: "p1",
      }),
    );
    const result = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`,
    );
    expect(result.body.groups.find((g) => g.key === "p3")?.totals.apiCostUsd).toBe(4);
  });

  it("takes a linked session's project from its directory when the session has none", async () => {
    t = await startCoordinator();
    const creds = await enrollHost(t);
    host = await FakeHost.connect(t, creds);
    await host.event("session.updated", hostSession("ses_p", { cwd: "/tmp/repo" }));
    t.c.store.putCheckout({
      id: "chk_p",
      projectId: "prj_p",
      hostId: creds.hostId,
      path: "/tmp/repo",
      commonDir: "/tmp/repo/.git",
      defaultBranch: "main",
      createdAt: t.c.store.nowIso(),
    });
    expect(
      t.c.ctx.ledger.resolve(creds.hostId, "/tmp/repo/sub", "/tmp/native-ses_p.jsonl"),
    ).toEqual({ sessionId: "ses_p", projectId: "prj_p" });
  });

  it("lists every provider with usage, and splits an unpriced provider's fee by tokens", async () => {
    const { bounds, at } = await seed();
    const free = (native: string, cwd: string, tokens: number): LedgerFacts => ({
      v: 1,
      sessions: [
        {
          nativeSessionId: native,
          sessionFile: `/f/${native}.jsonl`,
          cwd,
          startedAt: at(5 * HOUR),
          parentSessionFile: null,
          root: "sessions",
          name: native,
          runs: [
            {
              key: `${native}-r`,
              startedAt: at(5 * HOUR),
              endedAt: at(5 * HOUR + 60_000),
              lastAt: at(5 * HOUR + 60_000),
              outcome: "settled",
              prompts: [{ at: at(5 * HOUR), origin: "human" }],
              usage: [
                {
                  provider: "google",
                  model: "g",
                  calls: 1,
                  input: tokens,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  costUsd: 0,
                  modelMs: 1,
                },
              ],
              firstCall: null,
              outputTokensLast: 0,
            },
          ],
        },
      ],
    });
    const byCwd = (_h: string, cwd: string) => ({
      sessionId: null,
      projectId: cwd === "/a" ? "p1" : "p2",
    });
    t!.c.ctx.ledger.rows.ingestFacts("h1", free("G1", "/a", 3000), byCwd);
    t!.c.ctx.ledger.rows.ingestFacts("h1", free("G2", "/b", 1000), byCwd);
    const put = await t!.admin("PUT", "/api/settings/ledger", { planFees: { google: 30.4375 } });
    expect(put.body).toEqual({ planFees: { google: 30.4375 }, providers: ["anthropic", "google"] });
    const s = await get<LedgerSummary>(`/api/ledger/summary?bounds=${encodeURIComponent(bounds)}`);
    expect(s.body.totals.subscriptionCostUsd).toBeCloseTo(1);
    expect(s.body.groups.find((g) => g.key === "p1")!.totals.subscriptionCostUsd).toBeCloseTo(0.75);
  });

  it("counts declared background work in agent-hours, wall-clock and the timeline", async () => {
    const { bounds, at, base, byCwd } = await seed();
    const job = (key: string, from: number, to: number) => ({
      key,
      source: "bg",
      sourceLabel: "Background jobs",
      label: key,
      startedAt: at(from),
      endedAt: at(to),
      lastAt: at(to),
    });
    // Session C: one 10 minute turn at 5h, and three jobs that outlive it by 10 minutes.
    const start = 5 * HOUR;
    t!.c.ctx.ledger.rows.ingestFacts(
      "h1",
      {
        v: 1,
        sessions: [
          {
            nativeSessionId: "C",
            sessionFile: "/f/C.jsonl",
            cwd: "/a",
            startedAt: at(start),
            parentSessionFile: null,
            root: "sessions",
            name: "C",
            runs: [
              {
                key: "C-r",
                startedAt: at(start),
                endedAt: at(start + 600_000),
                lastAt: at(start + 600_000),
                outcome: "settled",
                prompts: [{ at: at(start), origin: "human" }],
                usage: [],
                firstCall: null,
                outputTokensLast: 0,
              },
            ],
            work: [
              job("j1", start + 60_000, start + 1_200_000),
              job("j2", start + 60_000, start + 1_200_000),
              job("j3", start + 60_000, start + 1_200_000),
            ],
          },
        ],
      },
      byCwd,
    );
    const { body } = await get<LedgerSummary>(
      `/api/ledger/summary?bounds=${encodeURIComponent(bounds)}&project=p1`,
    );
    // 60s turn only, then 3 agents for 1140s: 60 + 3 * 1140 = 3480s, plus session A's 600s.
    expect(body.totals.agentMs).toBe(600_000 + 60_000 + 3 * 1_140_000);
    // Union: A's 10 minutes and C's 20 minutes.
    expect(body.totals.agentWallMs).toBe(600_000 + 1_200_000);
    // Background added what the turn alone would not: 3 * 1140s - 540s (turn's remaining part).
    expect(body.totals.backgroundAgentMs).toBe(3 * 1_140_000 - 540_000);
    expect(body.totals.backgroundAgentMsBySource).toEqual({
      "Background jobs": 3 * 1_140_000 - 540_000,
    });
    expect(body.buckets[0]!.backgroundAgentMs).toBe(3 * 1_140_000 - 540_000);
    const tl = await get<LedgerTimeline>(
      `/api/ledger/timeline?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(DAY))}`,
    );
    const lane = tl.body.lanes.find((l) => l.title === "C")!;
    expect(lane.segments.some((x) => x.state === "work")).toBe(true);
    expect(Math.max(...lane.load!.map((x) => x.agents))).toBe(3);
    void base;
  });
});
