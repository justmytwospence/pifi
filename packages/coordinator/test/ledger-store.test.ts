import { join } from "node:path";
import type { LedgerFacts, Presence } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { EventHub, migrate, openDb, Store } from "../src/index.js";
import { LedgerStore } from "../src/ledger/store.js";
import { tempDir } from "./helpers.js";

let db: ReturnType<typeof openDb> | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

function make(clock?: () => Date) {
  db = openDb(join(tempDir("pifi-ledger-"), "db.sqlite"));
  migrate(db);
  const store = new Store(db, new EventHub(), clock);
  return { store, ledger: new LedgerStore(store) };
}

const T = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const run = (key: string, at: number) => ({
  key,
  startedAt: T(at),
  endedAt: T(at + 10),
  lastAt: T(at + 10),
  outcome: "settled" as const,
  prompts: [{ at: T(at), origin: "human" as const }],
  usage: [],
  firstCall: null,
  outputTokensLast: 0,
});
const work = (key: string, at: number) => ({
  key,
  source: "bg",
  sourceLabel: "Background jobs",
  label: "build",
  startedAt: T(at),
  endedAt: T(at + 10),
  lastAt: T(at + 10),
});
const facts = (
  native: string,
  startedAt: number,
  runs: ReturnType<typeof run>[],
  w: ReturnType<typeof work>[] = [],
): LedgerFacts => ({
  v: 1,
  sessions: [
    {
      nativeSessionId: native,
      sessionFile: `/f/${native}.jsonl`,
      cwd: "/w",
      startedAt: T(startedAt),
      parentSessionFile: null,
      root: "sessions",
      name: null,
      runs,
      ...(w.length > 0 ? { work: w } : {}),
    },
  ],
});
const none = () => ({ sessionId: null, projectId: null });
const count = (s: Store, sql: string) => (s.db.prepare(sql).get() as { n: number }).n;

describe("LedgerStore", () => {
  it("rotates tied unresolved rows, throttles, wraps and preserves assigned projects", () => {
    let now = Date.parse(T(0));
    const { store, ledger } = make(() => new Date(now));
    for (let i = 0; i < 501; i++)
      ledger.ingestFacts("h", facts(String(i).padStart(3, "0"), 0, []), none);
    store.db.prepare("UPDATE ledger_sessions SET project_id = 'old' WHERE native_id = '000'").run();
    let visited: string[] = [];
    const resolve = (_h: string, _cwd: string, file: string) => {
      visited.push(file);
      return { sessionId: "session", projectId: file.endsWith("500.jsonl") ? "new" : null };
    };
    ledger.resolveUnassigned(resolve);
    expect(visited).toHaveLength(500);
    ledger.resolveUnassigned(resolve);
    expect(visited).toHaveLength(500);
    now += 60_000;
    ledger.resolveUnassigned(resolve);
    expect(visited.at(-1)).toBe("/f/500.jsonl");
    expect(
      (
        store.db
          .prepare("SELECT project_id FROM ledger_sessions WHERE native_id = '000'")
          .get() as { project_id: string }
      ).project_id,
    ).toBe("old");
    now += 60_000;
    visited = [];
    ledger.resolveUnassigned(() => {
      visited.push("visited");
      return { sessionId: null, projectId: null };
    });
    expect(visited.length).toBeGreaterThan(0);
    const rev = ledger.rev;
    now += 60_000;
    ledger.resolveUnassigned(none);
    expect(ledger.rev).toBe(rev);
  });

  it("refuses a verified fill when a linked session belongs to another project", () => {
    const { store, ledger } = make();
    ledger.ingestFacts("h", facts("a", 0, []), none);
    store.db
      .prepare(`INSERT INTO sessions
      (id, host_id, project_id, runtime, native_session_file, last_activity_at, json)
      VALUES ('s', 'h', 'old', 'pi', '/f/a.jsonl', ?, '{}')`)
      .run(T(0));
    const rev = ledger.rev;
    expect(ledger.fillProject("h", "/w", "new")).toBe(0);
    expect(ledger.rev).toBe(rev);
    expect(ledger.fillProject("h", "/w", "old")).toBe(1);
  });

  it("fills only exact unassigned paths and refuses conflicting historical ownership", () => {
    const { store, ledger } = make();
    ledger.ingestFacts("h", facts("a", 0, []), none);
    ledger.ingestFacts("other", facts("b", 0, []), none);
    const nested = facts("c", 0, []);
    nested.sessions[0]!.cwd = "/w/nested";
    ledger.ingestFacts("h", nested, none);
    expect(ledger.unassignedPaths()).toHaveLength(3);
    const rev = ledger.rev;
    expect(ledger.fillProject("h", "/w", "p")).toBe(1);
    expect(ledger.rev).toBe(rev + 1);
    ledger.ingestFacts("h", facts("d", 0, []), none);
    expect(ledger.fillProject("h", "/w", "other")).toBe(0);
    expect(ledger.fillProject("h", "/w", "p")).toBe(1);
    expect(ledger.fillProject("h", "/w", "p")).toBe(0);
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_sessions WHERE project_id IS NULL")).toBe(
      2,
    );
  });

  it("replaces only the authenticated session and active source", () => {
    const { ledger } = make();
    ledger.ingestFacts(
      "h",
      facts("s", 0, [], [work("old", 1), { ...work("other", 1), source: "other" }]),
      none,
    );
    ledger.ingestFacts("h2", facts("s", 0, [], [work("elsewhere", 1)]), none);
    const replacement = facts("s", 0, [], [work("new", 1)]);
    replacement.sessions[0]!.replaceWorkSources = ["bg"];
    ledger.ingestFacts("h", replacement, none);
    expect(
      ledger
        .load(Date.parse(T(0)), Date.parse(T(20)))
        .work.map((w) => w.work_key)
        .sort(),
    ).toEqual(["elsewhere", "new", "other"]);
  });

  it("replays a multi-chunk replacement after a partial delivery without duplicate work", () => {
    const { ledger } = make();
    ledger.ingestFacts("h", facts("s", 0, [], [work("obsolete", 1)]), none);
    const first = facts("s", 0, [], [work("first", 1)]);
    first.sessions[0]!.replaceWorkSources = ["bg"];
    const next = facts("s", 0, [], [work("next", 2)]);
    ledger.ingestFacts("h", first, none);
    // Replaying the complete stream after a disconnect is safe; continuation chunks
    // upsert without clearing anything from the replacement chunk.
    for (const chunk of [first, next, next]) ledger.ingestFacts("h", chunk, none);
    expect(ledger.load(Date.parse(T(0)), Date.parse(T(20))).work.map((w) => w.work_key)).toEqual([
      "first",
      "next",
    ]);
  });

  it("loads old spanning work and open work updated after the window", () => {
    const { ledger } = make();
    const base = Date.parse(T(0));
    const day = 86_400_000;
    const data = facts("s", 0, [], [work("long", 1), work("open", 1), work("boundary", 1)]);
    data.sessions[0]!.work![0]!.endedAt = new Date(base + 20 * day).toISOString();
    data.sessions[0]!.work![1]!.endedAt = null;
    data.sessions[0]!.work![1]!.lastAt = new Date(base + 25 * day).toISOString();
    data.sessions[0]!.work![2]!.endedAt = new Date(base + 18 * day).toISOString();
    ledger.ingestFacts("h", data, none);
    expect(
      ledger
        .load(base + 18 * day, base + 19 * day)
        .work.map((w) => w.work_key)
        .sort(),
    ).toEqual(["long", "open"]);
  });
  it("upserts facts and keeps a linked session and project when later facts do not resolve", () => {
    const { store, ledger } = make();
    ledger.ingestFacts("h", facts("s1", 0, [run("r1", 1)]), () => ({
      sessionId: "ses_1",
      projectId: "p",
    }));
    ledger.ingestFacts("h", facts("s1", 0, [run("r1", 1), run("r2", 20)]), none);
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_runs")).toBe(2);
    const row = store.db
      .prepare("SELECT session_id, project_id FROM ledger_sessions")
      .get() as Record<string, string>;
    expect(row).toEqual({ session_id: "ses_1", project_id: "p" });
  });

  it("lets the earliest session keep a run that a fork copied", () => {
    const { store, ledger } = make();
    ledger.ingestFacts("h", facts("child", 100, [run("r1", 1)]), none);
    ledger.ingestFacts("h", facts("parent", 0, [run("r1", 1)]), none);
    expect(
      (store.db.prepare("SELECT native_id FROM ledger_runs").get() as { native_id: string })
        .native_id,
    ).toBe("parent");
    ledger.ingestFacts("h", facts("child", 100, [run("r1", 1)]), none);
    expect(
      (store.db.prepare("SELECT native_id FROM ledger_runs").get() as { native_id: string })
        .native_id,
    ).toBe("parent");
  });

  it("extends a view row within a minute and starts a new one for another session", () => {
    const { store, ledger } = make();
    const base = Date.parse(T(0));
    const p = (sessionId: string): Presence => ({
      foreground: true,
      interactedAt: null,
      viewing: { sessionId },
      focused: true,
    });
    ledger.notePresence("d", p("a"), new Date(base));
    ledger.notePresence("d", p("a"), new Date(base + 20_000));
    ledger.notePresence("d", p("a"), new Date(base + 40_000));
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_evidence WHERE kind = 'view'")).toBe(1);
    ledger.notePresence("d", p("b"), new Date(base + 50_000));
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_evidence WHERE kind = 'view'")).toBe(2);
    const first = store.db.prepare("SELECT to_at FROM ledger_evidence ORDER BY id").get() as {
      to_at: string;
    };
    expect(first.to_at).toBe(new Date(base + 40_000).toISOString());
  });

  it("ignores views from an unfocused window and joins web input within 30 seconds", () => {
    const { store, ledger } = make();
    const base = Date.parse(T(0));
    ledger.notePresence(
      "d",
      { foreground: true, interactedAt: null, viewing: { sessionId: "a" }, focused: false },
      new Date(base),
    );
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_evidence")).toBe(0);
    const at = (s: number): Presence => ({
      foreground: true,
      interactedAt: new Date(base + s).toISOString(),
      viewing: { sessionId: "a" },
      focused: true,
    });
    ledger.notePresence("d", at(1000), new Date(base + 1000));
    ledger.notePresence("d", at(20_000), new Date(base + 20_000));
    ledger.notePresence("d", at(80_000), new Date(base + 80_000));
    const rows = store.db
      .prepare("SELECT inputs FROM ledger_evidence WHERE kind = 'active' ORDER BY id")
      .all() as { inputs: number }[];
    expect(rows.map((r) => r.inputs)).toEqual([2, 1]);
  });

  it("keeps the first close time of a dialog block and skips policy dialogs", () => {
    const { store, ledger } = make();
    const i = (state: string, at: string | null, extra = {}) =>
      ({
        id: "int_1",
        sessionId: "s",
        state,
        createdAt: T(1),
        resolution: at ? { by: "u", summary: "", at } : null,
        ...extra,
      }) as never;
    ledger.noteInteraction(i("pending", null), new Date(T(2)));
    ledger.noteInteraction(i("resolved", T(5)), new Date(T(9)));
    ledger.noteInteraction(i("resolved", T(7)), new Date(T(9)));
    const b = store.db.prepare("SELECT opened_at, closed_at FROM ledger_blocks").get() as Record<
      string,
      string
    >;
    expect(b).toEqual({ opened_at: T(1), closed_at: T(5) });
    ledger.noteInteraction(
      i("pending", null, { id: "int_2", permission: { kind: "policy" } }),
      new Date(T(2)),
    );
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_blocks")).toBe(1);
  });

  it("links unassigned sessions newest first and writes only what changes", () => {
    let now = Date.UTC(2026, 0, 2);
    const { store, ledger } = make(() => new Date(now));
    ledger.ingestFacts("h", facts("old", 0, [run("r1", 1)]), none);
    now += 1000;
    ledger.ingestFacts("h", facts("new", 50, [run("r2", 51)]), none);
    const tried: string[] = [];
    const byFile = (_h: string, _cwd: string, file: string) => {
      tried.push(file);
      return file === "/f/new.jsonl"
        ? { sessionId: "ses_new", projectId: null }
        : { sessionId: null, projectId: null };
    };
    const rev0 = ledger.rev;
    ledger.resolveUnassigned(byFile);
    expect(tried).toEqual(["/f/new.jsonl", "/f/old.jsonl"]);
    expect(ledger.rev).toBe(rev0 + 1);
    const rev1 = ledger.rev;
    now += 61_000;
    ledger.resolveUnassigned(byFile);
    expect(tried).toHaveLength(4);
    expect(ledger.rev).toBe(rev1);
    const rows = store.db
      .prepare("SELECT native_id, session_id FROM ledger_sessions ORDER BY native_id")
      .all() as Record<string, string | null>[];
    expect(rows).toEqual([
      { native_id: "new", session_id: "ses_new" },
      { native_id: "old", session_id: null },
    ]);
  });

  it("round-trips plan fees", () => {
    const { ledger } = make();
    expect(ledger.getPlanFees()).toEqual({});
    ledger.setPlanFees({ anthropic: 200 });
    expect(ledger.getPlanFees()).toEqual({ anthropic: 200 });
  });

  it("keeps declared work once when a forked session file repeats it, under the earliest session", () => {
    const { store, ledger } = make();
    ledger.ingestFacts("h", facts("A", 0, [], [work("w1", 5)]), none);
    ledger.ingestFacts("h", facts("B", 20, [], [work("w1", 5)]), none);
    expect(count(store, "SELECT COUNT(*) AS n FROM ledger_work")).toBe(1);
    expect(
      (store.db.prepare("SELECT native_id FROM ledger_work").get() as { native_id: string })
        .native_id,
    ).toBe("A");
    expect(ledger.load(Date.parse(T(0)), Date.parse(T(100))).work).toHaveLength(1);
  });
});
