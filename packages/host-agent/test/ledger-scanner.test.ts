import { appendFileSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEDGER_FEATURE, LEDGER_WORK_FEATURE } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { HostDb, MIGRATIONS } from "../src/index.js";
import { LedgerScanner } from "../src/ledger/scanner.js";
import { createLogger } from "../src/logger.js";
import { tempDir } from "./helpers.js";

const dirs: { cleanup(): void }[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) d.cleanup();
});

const T = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const hdr = JSON.stringify({ type: "session", id: "s1", timestamp: T(0), cwd: "/w" });
const msg = (id: string, n: number, role: string, extra = {}) =>
  JSON.stringify({
    type: "message",
    id,
    parentId: null,
    timestamp: T(n),
    message: {
      role,
      stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 1 } },
      ...extra,
    },
  });

const bgRule = {
  adapterId: "bg",
  name: "Background jobs",
  customType: "x:task",
  key: "id",
  label: "name",
  startedAt: "startedAt",
  endedAt: "endedAt",
  where: { kind: "job" },
};
const task = (n: number, data: Record<string, unknown>) =>
  JSON.stringify({
    type: "custom",
    customType: "x:task",
    id: `t${n}`,
    parentId: null,
    timestamp: T(n),
    data: { id: "j1", name: "build", kind: "job", startedAt: 0, ...data },
  });

function setup(
  features: string[] = [LEDGER_FEATURE, LEDGER_WORK_FEATURE],
  workSet = { rules: [] as any[], fingerprint: "" },
) {
  const d = tempDir("pifi-ledger-");
  dirs.push(d);
  const root = join(d.path, "sessions");
  mkdirSync(join(root, "--w--"), { recursive: true });
  const db = new HostDb(":memory:");
  db.migrate(MIGRATIONS);
  const emitted: { type: string; data: any }[] = [];
  const link = {
    emit: (i: { type: string; data: unknown }) => {
      emitted.push(i as never);
      return {} as never;
    },
    negotiatedFeatures: new Set(features),
  };
  const scanner = new LedgerScanner({
    db,
    link: link as never,
    log: createLogger({ level: "silent" }),
    sessionsRoot: root,
    workRules: async () => workSet,
  });
  const file = join(root, "--w--", "2026-01-01T00-00-00-000Z_s1.jsonl");
  return { d, root, db, emitted, scanner, file, workSet, link };
}

describe("LedgerScanner", () => {
  it("backfills work on upgrade and replaces an active source even with no matches", async () => {
    const s = setup([LEDGER_FEATURE], { rules: [bgRule], fingerprint: "one" });
    writeFileSync(s.file, `${[hdr, task(1, { startedAt: Date.parse(T(1)) })].join("\n")}\n`);
    await s.scanner.scan();
    expect(s.emitted).toHaveLength(0);
    s.link.negotiatedFeatures.add(LEDGER_WORK_FEATURE);
    await s.scanner.scan();
    expect(s.emitted.at(-1)!.data.sessions[0].work).toHaveLength(1);
    expect(s.emitted.at(-1)!.data.sessions[0].replaceWorkSources).toEqual(["bg"]);
    s.workSet.rules = [{ ...bgRule, where: { kind: "other" } }];
    s.workSet.fingerprint = "two";
    await s.scanner.scan();
    expect(s.emitted.at(-1)!.data.sessions[0]).toMatchObject({
      runs: [],
      replaceWorkSources: ["bg"],
    });
    expect(s.emitted.at(-1)!.data.sessions[0].work).toBeUndefined();
  });
  it("does not advance a work cursor when capability changes mid-scan", async () => {
    const s = setup([LEDGER_FEATURE, LEDGER_WORK_FEATURE], { rules: [bgRule], fingerprint: "one" });
    writeFileSync(s.file, `${[hdr, task(1, { startedAt: Date.parse(T(1)) })].join("\n")}\n`);
    const scanning = s.scanner.scan();
    s.link.negotiatedFeatures.delete(LEDGER_WORK_FEATURE);
    await scanning;
    expect(s.emitted).toEqual([]);
    expect(s.db.get("SELECT offset FROM ledger_files WHERE path = ?", [s.file])).toBeUndefined();
    s.link.negotiatedFeatures.add(LEDGER_WORK_FEATURE);
    await s.scanner.scan();
    expect(s.emitted.at(-1)!.data.sessions[0].work).toHaveLength(1);
  });

  it("emits one fact with the closed runs and writes a cursor", async () => {
    const s = setup();
    writeFileSync(s.file, `${[hdr, msg("u1", 1, "user"), msg("a1", 2, "assistant")].join("\n")}\n`);
    const r = await s.scanner.scan();
    expect(r).toEqual({ files: 1, runs: 1 });
    expect(s.emitted).toHaveLength(1);
    expect(s.emitted[0]!.type).toBe("ledger.facts");
    expect(s.emitted[0]!.data.sessions[0].runs).toHaveLength(1);
    expect(s.db.get("SELECT offset FROM ledger_files WHERE path = ?", [s.file])).toBeTruthy();
  });

  it("skips an unchanged file and emits only new runs after an append", async () => {
    const s = setup();
    writeFileSync(s.file, `${[hdr, msg("u1", 1, "user"), msg("a1", 2, "assistant")].join("\n")}\n`);
    await s.scanner.scan();
    expect(await s.scanner.scan()).toEqual({ files: 0, runs: 0 });
    appendFileSync(
      s.file,
      [msg("u2", 10, "user"), msg("a2", 11, "assistant", { stopReason: "toolUse" })].join("\n") +
        "\n",
    );
    const r = await s.scanner.scan();
    expect(r.runs).toBe(1);
    const last = s.emitted.at(-1)!;
    expect(last.data.sessions[0].runs).toHaveLength(1);
    expect(last.data.sessions[0].runs[0].outcome).toBe("open");
  });

  it("does not consume a partial trailing line", async () => {
    const s = setup();
    const partial = msg("a1", 2, "assistant").slice(0, 40);
    writeFileSync(s.file, `${[hdr, msg("u1", 1, "user")].join("\n")}\n${partial}`);
    await s.scanner.scan();
    appendFileSync(s.file, `${msg("a1", 2, "assistant").slice(40)}\n`);
    const r = await s.scanner.scan();
    expect(r.runs).toBe(1);
    expect(s.emitted.at(-1)!.data.sessions[0].runs[0].outcome).toBe("settled");
  });

  it("rescans a truncated file from the start", async () => {
    const s = setup();
    writeFileSync(s.file, `${[hdr, msg("u1", 1, "user"), msg("a1", 2, "assistant")].join("\n")}\n`);
    await s.scanner.scan();
    truncateSync(s.file, 0);
    writeFileSync(s.file, `${[hdr, msg("u", 5, "user"), msg("a", 6, "assistant")].join("\n")}\n`);
    const r = await s.scanner.scan();
    expect(r.runs).toBe(1);
  });

  it("emits nothing for a file without a session header", async () => {
    const s = setup();
    writeFileSync(s.file, '{"role":"user","content":[]}\n');
    await s.scanner.scan();
    expect(s.emitted).toHaveLength(0);
  });

  it("does nothing without the negotiated feature", async () => {
    const s = setup([]);
    writeFileSync(s.file, `${[hdr, msg("u1", 1, "user"), msg("a1", 2, "assistant")].join("\n")}\n`);
    expect(await s.scanner.scan()).toEqual({ files: 0, runs: 0 });
    expect(s.emitted).toHaveLength(0);
  });

  it("learns extra roots outside the sessions root only", async () => {
    const s = setup();
    const extra = join(s.d.path, "subs");
    mkdirSync(extra);
    s.scanner.noteSessionFile(join(s.root, "--w--", "x.jsonl"));
    expect(s.db.getMeta("ledger.roots")).toBeNull();
    s.scanner.noteSessionFile(join(extra, "a.jsonl"));
    s.scanner.noteSessionFile(join(extra, "b.jsonl"));
    expect(JSON.parse(s.db.getMeta("ledger.roots")!)).toEqual([extra]);
    writeFileSync(
      join(extra, "2026-01-01T00-00-01-000Z_s2.jsonl"),
      `${[hdr, msg("a1", 2, "assistant")].join("\n")}\n`,
    );
    await s.scanner.scan();
    expect(s.emitted[0]!.data.sessions[0].root).toBe("extra");
  });

  it("learns only directories that resolve under Pi's agent directory", () => {
    const s = setup();
    s.scanner.noteSessionFile(join(s.d.path, "..", "..", "x", "y.jsonl"));
    s.scanner.noteSessionFile(`${s.d.path}/../../x/y.jsonl`);
    s.scanner.noteSessionFile("/elsewhere/sessions/z.jsonl");
    expect(s.db.getMeta("ledger.roots")).toBeNull();
    const subs = join(s.d.path, "subagents", "sessions");
    s.scanner.noteSessionFile(`${subs}/./c1.jsonl`);
    expect(JSON.parse(s.db.getMeta("ledger.roots")!)).toEqual([subs]);
  });

  it("follows a session file named in an entry, when it lies under the agent directory", async () => {
    const s = setup();
    const subs = join(s.d.path, "subagents", "sessions");
    mkdirSync(subs, { recursive: true });
    const child = join(subs, "2026-01-01T00-00-05-000Z_c1.jsonl");
    const childHdr = JSON.stringify({ type: "session", id: "c1", timestamp: T(5), cwd: "/w" });
    writeFileSync(
      child,
      `${[childHdr, msg("cu", 6, "user"), msg("ca", 7, "assistant")].join("\n")}\n`,
    );
    const ref = (file: string) =>
      JSON.stringify({
        type: "custom",
        customType: "x:run",
        data: { sessionFile: file },
        id: "r",
        timestamp: T(3),
      });
    writeFileSync(
      s.file,
      `${[hdr, msg("u1", 1, "user"), ref(child), ref("/elsewhere/sessions/z.jsonl"), msg("a1", 2, "assistant")].join("\n")}\n`,
    );
    const r = await s.scanner.scan();
    expect(JSON.parse(s.db.getMeta("ledger.roots")!)).toEqual([subs]);
    expect(r.runs).toBe(2);
    const facts = s.emitted.flatMap((e) => e.data.sessions);
    expect(
      facts.find((f: { nativeSessionId: string }) => f.nativeSessionId === "c1"),
    ).toMatchObject({
      root: "extra",
    });
    expect(
      facts.find((f: { nativeSessionId: string }) => f.nativeSessionId === "c1").runs[0].prompts[0]
        .origin,
    ).toBe("agent");
  });

  it("emits a fact with only work for a file with only plugin task records", async () => {
    const s = setup([LEDGER_FEATURE, LEDGER_WORK_FEATURE], { rules: [bgRule], fingerprint: "f1" });
    writeFileSync(
      s.file,
      `${[hdr, task(1, { startedAt: Date.parse(T(1)) }), task(5, { startedAt: Date.parse(T(1)), endedAt: Date.parse(T(5)) })].join("\n")}\n`,
    );
    await s.scanner.scan();
    expect(s.emitted).toHaveLength(1);
    const fact = s.emitted[0]!.data.sessions[0];
    expect(fact.runs).toEqual([]);
    expect(fact.work).toHaveLength(1);
    expect(fact.work[0]).toMatchObject({
      source: "bg",
      sourceLabel: "Background jobs",
      label: "build",
      startedAt: T(1),
      endedAt: T(5),
    });
  });

  it("reads every file again when the rules change, and not otherwise", async () => {
    const s = setup([LEDGER_FEATURE, LEDGER_WORK_FEATURE], { rules: [], fingerprint: "" });
    writeFileSync(s.file, `${[hdr, task(1, { startedAt: Date.parse(T(1)) })].join("\n")}\n`);
    await s.scanner.scan();
    expect(s.emitted).toHaveLength(0);
    expect(await s.scanner.scan()).toEqual({ files: 0, runs: 0 });
    s.workSet.rules = [bgRule];
    s.workSet.fingerprint = "f1";
    const r = await s.scanner.scan();
    expect(r.files).toBe(1);
    expect(s.emitted).toHaveLength(1);
    expect(s.emitted[0]!.data.sessions[0].work[0].endedAt).toBeNull();
    expect(await s.scanner.scan()).toEqual({ files: 0, runs: 0 });
  });
});
