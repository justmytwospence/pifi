import { join } from "node:path";
import { QuotaForecast, type TrackerQuota } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { EventHub, migrate, openDb, Store } from "../src/index.js";
import {
  forecastWindows,
  type QuotaLink,
  type QuotaSample,
  quotaGroupId,
  quotaRevision,
} from "../src/ledger/quota.js";
import { LedgerStore } from "../src/ledger/store.js";
import { tempDir } from "./helpers.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 0, 10, 12);
const RESET = NOW + 4 * HOUR;
const KEY = "a".repeat(64);

/** A reading `ago` milliseconds before now. */
const sample = (ago: number, usedPct: number, over: Partial<QuotaSample> = {}): QuotaSample => ({
  hostId: "h1",
  provider: "anthropic",
  source: "pi",
  accountKey: null,
  key: "5h",
  label: "5 hours",
  usedPct,
  observedAt: NOW - ago,
  resetAt: RESET,
  ...over,
});
const link = (...hostIds: string[]): QuotaLink[] =>
  hostIds.map((hostId) => ({
    provider: "anthropic",
    source: "pi",
    hostId,
    groupId: quotaGroupId("anthropic", "pi", hostIds),
  }));
/** The one limit of the one account these samples make. */
const only = (samples: QuotaSample[], links: QuotaLink[] = []) => {
  const accounts = forecastWindows(samples, links, NOW);
  expect(accounts).toHaveLength(1);
  expect(accounts[0]!.windows).toHaveLength(1);
  return accounts[0]!.windows[0]!;
};
const burn = (over: Partial<QuotaSample> = {}) => [
  sample(HOUR, 20, over),
  sample(30 * MINUTE, 30, over),
  sample(0, 40, over),
];

describe("forecastWindows", () => {
  it("projects from the latest reading: 20% to 40% in an hour runs out three hours later", () => {
    expect(only(burn())).toEqual({
      key: "5h",
      label: "5 hours",
      usedPct: 40,
      observedAt: NOW,
      resetAt: RESET,
      ratePerHour: 20,
      exhaustsAt: NOW + 3 * HOUR,
      state: "runs_out",
    });
    const older = burn().map((s) => ({ ...s, observedAt: s.observedAt - 10 * MINUTE }));
    expect(only(older).exhaustsAt).toBe(NOW - 10 * MINUTE + 3 * HOUR);
  });

  it("says a limit is likely to last only when it would run out after the reset", () => {
    expect(only(burn({ resetAt: NOW + 3 * HOUR })).state).toBe("runs_out");
    expect(only(burn({ resetAt: NOW + 3 * HOUR - 1 }))).toMatchObject({
      state: "likely_to_last",
      exhaustsAt: NOW + 3 * HOUR,
    });
  });

  it("uses only the readings since the last reset", () => {
    const rolled = [
      sample(3 * HOUR, 70, { resetAt: NOW - 2 * HOUR }),
      sample(2.5 * HOUR, 90, { resetAt: NOW - 2 * HOUR }),
    ];
    expect(only([...rolled, ...burn()]).ratePerHour).toBe(20);
    // The reset time moved although the percentage kept rising.
    const early = sample(2 * HOUR, 1, { resetAt: RESET - MINUTE - 1 });
    expect(only([early, ...burn()]).ratePerHour).toBe(20);
    // Within a minute it is the same reset, reported with some jitter.
    expect(only([sample(2 * HOUR, 10, { resetAt: RESET - MINUTE }), ...burn()]).ratePerHour).toBe(
      15,
    );
  });

  it("discards what came before a decrease", () => {
    expect(only([sample(2 * HOUR, 50), ...burn()]).ratePerHour).toBe(20);
    expect(only([sample(HOUR, 20), sample(30 * MINUTE, 60), sample(0, 40)])).toMatchObject({
      state: "collecting",
      ratePerHour: null,
      exhaustsAt: null,
    });
  });

  it("looks back 24 hours at most", () => {
    const week = { resetAt: NOW + 5 * DAY };
    const at = (ago: number, pct: number) => sample(ago, pct, week);
    expect(only([at(DAY + 1, 0), at(DAY, 10), at(HOUR, 30), at(0, 34)]).ratePerHour).toBe(1);
  });

  it("needs three readings over half an hour", () => {
    expect(only([sample(HOUR, 20), sample(0, 40)]).state).toBe("collecting");
    expect(only([sample(HOUR, 20), sample(HOUR, 20), sample(0, 40)]).state).toBe("collecting");
    const short = [sample(30 * MINUTE - 1, 20), sample(10 * MINUTE, 30), sample(0, 40)];
    expect(only(short)).toMatchObject({ state: "collecting", ratePerHour: null });
    short[0] = sample(30 * MINUTE, 20);
    expect(only(short)).toMatchObject({ state: "runs_out", ratePerHour: 40 });
  });

  it("says there is no burn when enough readings are level", () => {
    expect(only([sample(HOUR, 20), sample(30 * MINUTE, 20), sample(0, 20)])).toMatchObject({
      state: "no_recent_burn",
      ratePerHour: 0,
      exhaustsAt: null,
    });
  });

  it("gives no estimate without a reset, with old readings or after the reset", () => {
    const none = { ratePerHour: null, exhaustsAt: null };
    expect(only(burn({ resetAt: null }))).toMatchObject({ state: "reset_unknown", ...none });
    const aged = (ago: number) => burn().map((s) => ({ ...s, observedAt: s.observedAt - ago }));
    expect(only(aged(15 * MINUTE)).state).toBe("runs_out");
    expect(only(aged(15 * MINUTE + 1))).toMatchObject({ state: "stale", ...none });
    expect(only(burn({ resetAt: NOW }))).toMatchObject({ state: "awaiting_reset", ...none });
  });

  it("puts a passed reset first, then age, then a full limit", () => {
    expect(only([sample(HOUR, 100, { resetAt: NOW - 1 })]).state).toBe("awaiting_reset");
    expect(only([sample(HOUR, 100)]).state).toBe("stale");
    expect(only([sample(0, 100, { resetAt: null })])).toMatchObject({
      state: "limit_reached",
      exhaustsAt: null,
    });
    expect(only([sample(0, 40, { resetAt: null })]).state).toBe("reset_unknown");
  });

  it("ignores readings from the future and leaves out accounts older than a week", () => {
    expect(only([...burn(), sample(-2 * MINUTE - 1, 90)]).usedPct).toBe(40);
    expect(only([sample(-2 * MINUTE, 90)]).usedPct).toBe(90);
    expect(forecastWindows([sample(7 * DAY, 10)], [], NOW)).toHaveLength(1);
    expect(forecastWindows([sample(7 * DAY + 1, 10)], [], NOW)).toEqual([]);
  });

  it("keeps a very slow burn within what a date can hold", () => {
    const slow = [sample(HOUR, 20), sample(30 * MINUTE, 20), sample(0, 20 + 1e-12)];
    const account = forecastWindows(slow, [], NOW);
    expect(account[0]!.windows[0]!.state).toBe("likely_to_last");
    expect(Number.isNaN(new Date(account[0]!.windows[0]!.exhaustsAt!).getTime())).toBe(false);
    expect(() =>
      QuotaForecast.parse({ generatedAt: NOW, revision: "", links: [], accounts: account }),
    ).not.toThrow();
  });
});

describe("accounts", () => {
  it("joins a named account across hosts and sources, counting a shared reading once", () => {
    const named = { accountKey: KEY };
    const samples = [
      ...burn(named),
      sample(HOUR, 20, { ...named, hostId: "h2" }),
      // h1 has the more recent readings, so its value stands for the shared time.
      sample(30 * MINUTE, 35, { ...named, hostId: "h2", source: "claude-code" }),
    ];
    const accounts = forecastWindows(samples, [], NOW);
    expect(accounts).toMatchObject([{ identity: "verified", source: "pi", hostIds: ["h1", "h2"] }]);
    expect(accounts[0]!.windows).toMatchObject([{ usedPct: 40, ratePerHour: 20 }]);
    expect(JSON.stringify(accounts)).not.toContain(KEY);
    const later = [...samples, sample(-1, 41, { ...named, hostId: "h2", source: "claude-code" })];
    const next = forecastWindows(later, [], NOW);
    expect(next[0]).toMatchObject({ id: accounts[0]!.id, source: "claude-code" });
  });

  it("never joins two names, or a named and an unnamed account, even when linked", () => {
    const samples = [
      sample(0, 10),
      sample(0, 10, { hostId: "h2" }),
      sample(0, 10, { accountKey: KEY }),
      sample(0, 10, { accountKey: "b".repeat(64) }),
      sample(0, 10, { accountKey: KEY, provider: "openai" }),
    ];
    const accounts = forecastWindows(samples, link("h1", "h2"), NOW);
    expect(accounts.map((a) => [a.provider, a.identity, a.hostIds]).sort()).toEqual([
      ["anthropic", "linked", ["h1", "h2"]],
      ["anthropic", "verified", ["h1"]],
      ["anthropic", "verified", ["h1"]],
      ["openai", "verified", ["h1"]],
    ]);
  });

  it("keeps unnamed accounts apart per host and source until their hosts are linked", () => {
    const samples = [
      sample(HOUR, 20),
      sample(30 * MINUTE, 30, { hostId: "h2" }),
      sample(0, 40),
      sample(0, 5, { source: "claude-code" }),
    ];
    const apart = forecastWindows(samples, [], NOW);
    expect(apart.map((a) => [a.source, a.identity, a.hostIds])).toEqual([
      ["claude-code", "unverified", ["h1"]],
      ["pi", "unverified", ["h1"]],
      ["pi", "unverified", ["h2"]],
    ]);
    const joined = forecastWindows(samples, link("h1", "h2"), NOW);
    expect(joined.map((a) => [a.source, a.identity, a.hostIds])).toEqual([
      ["claude-code", "unverified", ["h1"]],
      ["pi", "linked", ["h1", "h2"]],
    ]);
    expect(joined[1]!.windows[0]!.ratePerHour).toBe(20);
  });

  it("treats a link with one reporting host as that host alone", () => {
    const [alone] = forecastWindows([sample(0, 10)], [], NOW);
    expect(forecastWindows([sample(0, 10)], link("h1", "h2"), NOW)).toEqual([alone]);
  });

  it("gives the same answer whatever order the rows come in", () => {
    const samples = [
      ...burn(),
      ...burn({ hostId: "h2" }),
      ...burn({ key: "week", label: "Week" }),
      ...burn({ accountKey: KEY, hostId: "h3" }),
      sample(30 * MINUTE, 31, { accountKey: KEY, hostId: "h4" }),
    ];
    const links = link("h1", "h2");
    const a = forecastWindows(samples, links, NOW);
    expect(forecastWindows([...samples].reverse(), [...links].reverse(), NOW)).toEqual(a);
    expect(a.find((x) => x.identity === "linked")!.windows.map((w) => w.key)).toEqual([
      "5h",
      "week",
    ]);
  });

  it("changes the revision with the links and not with their order", () => {
    const links = link("h1", "h2");
    expect(quotaRevision([...links].reverse())).toBe(quotaRevision(links));
    expect(quotaRevision([])).not.toBe(quotaRevision(links));
    expect(quotaRevision(link("h1", "h2", "h3"))).not.toBe(quotaRevision(links));
    expect(quotaRevision(links).length).toBeLessThanOrEqual(64);
  });
});

describe("stored readings", () => {
  let db: ReturnType<typeof openDb> | undefined;
  afterEach(() => {
    db?.close();
    db = undefined;
  });
  function make() {
    db = openDb(join(tempDir("pifi-quota-"), "db.sqlite"));
    migrate(db);
    const store = new Store(db, new EventHub(), () => new Date(NOW));
    // Only the columns the query joins on matter here.
    db.prepare(
      "INSERT INTO hosts (id, name, json, credential_hash, created_at) VALUES ('h1', 'one', '{}', 'x', ?)",
    ).run(new Date(NOW).toISOString());
    return new LedgerStore(store);
  }
  const reading = (at: number, usedPct: number): TrackerQuota => ({
    provider: "anthropic",
    source: "pi",
    windows: [{ key: "5h", label: "5 hours", usedPct, observedAt: at, resetAt: RESET }],
  });
  const stored = () =>
    db!.prepare("SELECT observed_at AS at, used_pct AS pct FROM quota_samples ORDER BY at").all();

  it("keeps the newest reading in five minutes, in whatever order they come", () => {
    const rows = make();
    const rev = rows.rev;
    const at = NOW - HOUR;
    rows.recordQuota("h1", reading(at + MINUTE, 11), NOW);
    rows.recordQuota("h1", reading(at + 3 * MINUTE, 13), NOW);
    rows.recordQuota("h1", reading(at + 2 * MINUTE, 12), NOW);
    rows.recordQuota("h1", reading(at + 3 * MINUTE, 14), NOW);
    rows.recordQuota("h1", reading(at + 5 * MINUTE, 15), NOW);
    expect(stored()).toEqual([
      { at: at + 3 * MINUTE, pct: 14 },
      { at: at + 5 * MINUTE, pct: 15 },
    ]);
    // Named and unnamed readings of one limit are separate streams.
    rows.recordQuota("h1", { ...reading(at + 4 * MINUTE, 50), accountKey: KEY }, NOW);
    expect(stored()).toHaveLength(3);
    expect(rows.quotaSamples(NOW).map((s) => s.accountKey)).toEqual([null, KEY, null]);
    expect(rows.rev).toBe(rev);
  });

  it("refuses readings from the future and expired ones, and removes what expires", () => {
    const rows = make();
    rows.recordQuota("h1", reading(NOW + 2 * MINUTE + 1, 1), NOW);
    rows.recordQuota("h1", reading(NOW - 35 * DAY - 1, 1), NOW);
    expect(stored()).toEqual([]);
    rows.recordQuota("h1", reading(NOW - 35 * DAY, 2), NOW);
    rows.recordQuota("h1", reading(NOW + 2 * MINUTE, 3), NOW);
    expect(stored()).toHaveLength(2);
    rows.recordQuota("h1", reading(NOW + 10 * MINUTE, 4), NOW + 10 * MINUTE);
    expect(stored().map((r) => r.pct)).toEqual([3, 4]);
    const plan = db!
      .prepare("EXPLAIN QUERY PLAN DELETE FROM quota_samples WHERE observed_at < ?")
      .all(0) as { detail: string }[];
    expect(plan.map((p) => p.detail).join()).toContain("USING INDEX quota_samples_observed");
  });

  it("reads a day of readings, and the last one of a limit nobody read since", () => {
    const rows = make();
    for (const ago of [3 * DAY, 2 * DAY]) rows.recordQuota("h1", reading(NOW - ago, 5), NOW);
    expect(rows.quotaSamples(NOW).map((s) => s.observedAt)).toEqual([NOW - 2 * DAY]);
    rows.recordQuota("h1", reading(NOW - HOUR, 6), NOW);
    rows.recordQuota("h1", reading(NOW, 7), NOW);
    expect(rows.quotaSamples(NOW).map((s) => s.usedPct)).toEqual([6, 7]);
    // A host this coordinator does not know is not shown.
    rows.recordQuota("h9", reading(NOW, 7), NOW);
    expect(rows.quotaSamples(NOW).map((s) => s.hostId)).toEqual(["h1", "h1"]);
  });
});
