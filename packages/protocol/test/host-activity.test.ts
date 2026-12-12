import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HostActivityResult, HostActivityRow, HostActivityV1, HostCommand } from "../src/index.js";

const fixture = JSON.parse(
  readFileSync(new URL("fixtures/host-activity.json", import.meta.url), "utf8"),
);
const row = fixture.jobs[0];

function rows(n: number): unknown[] {
  return Array.from({ length: n }, (_, i) => ({
    ...row,
    id: `123e4567-e89b-42d3-a456-${i.toString(16).padStart(12, "0")}`,
  }));
}

describe("host activity display schema", () => {
  it("reads the exact suite fixture, a fresh empty view, and row-free status responses", () => {
    expect(HostActivityResult.parse({ state: "available", ageMs: 0, view: fixture })).toEqual({
      state: "available",
      ageMs: 0,
      view: fixture,
    });
    expect(HostActivityV1.parse({ ...fixture, jobs: [] }).jobs).toEqual([]);
    for (const state of ["stale", "unavailable"]) {
      expect(HostActivityResult.parse({ state })).toEqual({ state });
      expect(HostActivityResult.safeParse({ state, view: fixture }).success).toBe(false);
    }
    expect(
      HostActivityRow.parse({
        ...row,
        state: "queued",
        load: "bounded",
        workers: 2,
        ahead: 1,
        earlier: 0,
        reason: "Small-job lane in use",
      }),
    ).toMatchObject({ state: "queued", ahead: 1, earlier: 0 });
  });

  it("requires a bounded integer age only for available receipts", () => {
    const available = { state: "available", view: fixture };
    for (const ageMs of [undefined, -1, 0.5, 15001, Infinity]) {
      expect(HostActivityResult.safeParse({ ...available, ageMs }).success).toBe(false);
    }
    expect(HostActivityResult.safeParse({ ...available, ageMs: 15000 }).success).toBe(true);
    expect(HostActivityResult.safeParse({ state: "stale", ageMs: 0 }).success).toBe(false);
  });

  it.each([
    { command: "sensitive" },
    { pgid: 123 },
    { logPath: "/tmp/log" },
    { sessionId: "native" },
    { ownerKey: "secret" },
    { id: "12345" },
    { startedAt: 1.5 },
    { fraction: 1.1 },
    { cores: Infinity },
    { workers: 0 },
    { ahead: -1 },
    { earlier: Number.MAX_SAFE_INTEGER + 1 },
    { project: "a/b" },
    { label: "npm run build" },
    { label: "https:example" },
    { label: "TOKEN=secret" },
    { label: "abcdefghijklmnopqrstuvwx" },
    { label: "Build\n" },
    { label: "Build\u202e" },
    { label: "Build\u001b" },
    { label: "A B".repeat(17) },
    { reason: "see www.example.com" },
    { reason: "CPU busy\n" },
    { reason: "A ".repeat(65) },
  ])("rejects unsafe or invalid row data %j", (bad) => {
    expect(HostActivityRow.safeParse({ ...row, ...bad }).success).toBe(false);
  });

  it("bounds counts, uniqueness, top-level fields and encoded size", () => {
    for (const bad of [
      { jobs: [row, { ...row, id: row.id.toUpperCase() }] },
      { jobs: rows(257) },
      { busyPercent: 101 },
      { sampledAt: -1 },
      { cpuCount: 0 },
      { version: 2 },
      { history: [] },
    ])
      expect(HostActivityV1.safeParse({ ...fixture, ...bad }).success).toBe(false);
    expect(HostActivityV1.safeParse({ ...fixture, jobs: rows(256) }).success).toBe(true);
    const large = rows(256).map((job) => ({
      ...(job as HostActivityRow),
      project: "𠀀".repeat(48),
      label: "𠀀".repeat(48),
      reason: "𠀀".repeat(128),
    }));
    expect(HostActivityRow.safeParse(large[0]).success).toBe(true);
    expect(HostActivityV1.safeParse({ ...fixture, jobs: large }).success).toBe(false);
  });

  it("accepts only a zero-argument host activity command", () => {
    expect(HostCommand.parse({ type: "host.activity" })).toEqual({ type: "host.activity" });
    expect(
      HostCommand.safeParse({ type: "host.activity", path: "/tmp/current.json" }).success,
    ).toBe(false);
    expect(HostCommand.safeParse({ type: "host.activity", sessionId: "ses_1" }).success).toBe(
      false,
    );
  });
});
