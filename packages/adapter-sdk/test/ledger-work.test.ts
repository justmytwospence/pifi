import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverLedgerWorkRules, type LedgerWorkRule, parseManifest } from "../src/index.js";
import { manifest, tmp, writeAdapterDir } from "./helpers.js";

const rule = (extra: Partial<LedgerWorkRule> = {}): LedgerWorkRule => ({
  name: "Background jobs",
  customType: "x:task",
  key: "id",
  label: "name",
  startedAt: "startedAt",
  endedAt: "endedAt",
  where: { kind: "job" },
  ...extra,
});

describe("manifest ledger.work", () => {
  it("accepts a rule", () => {
    const m = parseManifest(manifest("x", { ledger: { work: [rule()] } }));
    expect(m.ledger?.work[0]?.customType).toBe("x:task");
  });

  it.each([
    ["a double dot", { key: "a..b" }],
    ["a leading digit", { key: "1x" }],
    ["five segments", { startedAt: "a.b.c.d.e" }],
    ["a bad where path", { where: { "a b": 1 } }],
    ["an unknown key", { extra: 1 } as never],
  ])("rejects %s", (_n, extra) => {
    expect(() => parseManifest(manifest("x", { ledger: { work: [rule(extra)] } }))).toThrow();
  });

  it("rejects more than 16 rules", () => {
    const work = Array.from({ length: 17 }, () => rule());
    expect(() => parseManifest(manifest("x", { ledger: { work } }))).toThrow();
  });
});

describe("discoverLedgerWorkRules", () => {
  const owner = (dir: string, id: string, work: LedgerWorkRule[]) =>
    writeAdapterDir(join(dir, id), id, "export default {};", { ledger: { work } });

  it("finds an owner adapter's rules with its id", async () => {
    const ownerDir = tmp();
    owner(ownerDir, "bg", [rule()]);
    const set = await discoverLedgerWorkRules({ ownerDir, agentDir: tmp() });
    expect(set.rules).toEqual([{ ...rule(), adapterId: "bg" }]);
    expect(set.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("has an empty fingerprint without rules", async () => {
    const ownerDir = tmp();
    writeAdapterDir(join(ownerDir, "plain"), "plain", "export default {};");
    const set = await discoverLedgerWorkRules({ ownerDir, agentDir: tmp() });
    expect(set).toEqual({ rules: [], fingerprint: "" });
  });

  it("changes the fingerprint with the rules and keeps it for equal ones", async () => {
    const a = tmp();
    const b = tmp();
    const c = tmp();
    owner(a, "bg", [rule()]);
    owner(b, "bg", [rule()]);
    owner(c, "bg", [rule({ name: "Other" })]);
    const fp = async (d: string) =>
      (await discoverLedgerWorkRules({ ownerDir: d, agentDir: tmp() })).fingerprint;
    expect(await fp(a)).toBe(await fp(b));
    expect(await fp(a)).not.toBe(await fp(c));
  });

  it("reads a user package's adapter, and an owner adapter wins over the same id", async () => {
    const ownerDir = tmp();
    owner(ownerDir, "bg", [rule({ name: "Owner" })]);
    const agentDir = tmp();
    const pkg = join(tmp(), "pkg");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "pkg", version: "1.0.0", pifi: { adapter: ["adapter", "other"] } }),
    );
    writeAdapterDir(join(pkg, "adapter"), "bg", "export default {};", {
      ledger: { work: [rule({ name: "Plugin" })] },
    });
    writeAdapterDir(join(pkg, "other"), "other", "export default {};", {
      ledger: { work: [rule({ name: "Other", customType: "o:t" })] },
    });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
    const set = await discoverLedgerWorkRules({ ownerDir, agentDir });
    expect(set.rules.map((r) => [r.adapterId, r.name])).toEqual([
      ["bg", "Owner"],
      ["other", "Other"],
    ]);
  });
});
