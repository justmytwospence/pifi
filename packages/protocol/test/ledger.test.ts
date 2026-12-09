import { describe, expect, it } from "vitest";
import { LedgerEvidenceBatch, LedgerFacts } from "../src/ledger.js";

const run = {
  key: "a@2026-01-01T00:00:00.000Z",
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: null,
  lastAt: "2026-01-01T00:00:00.000Z",
  outcome: "open",
  prompts: [{ at: "2026-01-01T00:00:00.000Z", origin: "human" }],
  usage: [],
  firstCall: null,
  outputTokensLast: 0,
};
const session = {
  nativeSessionId: "s",
  sessionFile: "/x.jsonl",
  cwd: "/x",
  startedAt: "2026-01-01T00:00:00.000Z",
  parentSessionFile: null,
  root: "sessions",
  name: null,
  runs: [run],
};

describe("ledger schemas", () => {
  it("accepts valid facts", () => {
    expect(LedgerFacts.parse({ v: 1, sessions: [session] })).toBeTruthy();
  });
  it("rejects a run with no prompts", () => {
    const bad = { v: 1, sessions: [{ ...session, runs: [{ ...run, prompts: [] }] }] };
    expect(LedgerFacts.safeParse(bad).success).toBe(false);
  });
  it("accepts evidence and rejects 65 events", () => {
    const ev = { k: "focus", at: 1, focused: true };
    expect(LedgerEvidenceBatch.safeParse({ v: 1, source: "terminal", events: [ev] }).success).toBe(
      true,
    );
    const many = Array.from({ length: 65 }, () => ev);
    expect(LedgerEvidenceBatch.safeParse({ v: 1, source: "terminal", events: many }).success).toBe(
      false,
    );
  });
});
