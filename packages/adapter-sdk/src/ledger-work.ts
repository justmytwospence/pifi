import { createHash } from "node:crypto";
import { defaultOwnerAdapterDir, discoverPiPackages, piAgentDir } from "./discovery.js";
import { type AdapterManifest, type LedgerWorkRule, loadManifest } from "./manifest.js";
import { subdirsWithManifest } from "./registry.js";

export interface ResolvedWorkRule extends LedgerWorkRule {
  adapterId: string;
}
export interface LedgerWorkRuleSet {
  rules: ResolvedWorkRule[];
  /** Changes whenever the rules do; empty when there are none. */
  fingerprint: string;
}

export interface LedgerWorkRuleOptions {
  ownerDir?: string;
  agentDir?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/**
 * The agent-work rules adapters declare (`ledger.work` in their manifests), from the owner adapter
 * directory and the user's Pi packages. Whether the adapter is enabled in a session does not
 * matter: a rule only matches entries the plugin actually wrote. Project adapters are not read.
 * Never throws.
 */
export async function discoverLedgerWorkRules(
  opts: LedgerWorkRuleOptions = {},
): Promise<LedgerWorkRuleSet> {
  const manifests: AdapterManifest[] = [];
  try {
    for (const dir of await subdirsWithManifest(opts.ownerDir ?? defaultOwnerAdapterDir())) {
      try {
        manifests.push((await loadManifest(dir)).manifest);
      } catch {
        /* An unreadable owner adapter has no rules. */
      }
    }
  } catch {
    /* No owner directory. */
  }
  try {
    const found = await discoverPiPackages({
      agentDir: opts.agentDir ?? piAgentDir(opts.env, opts.home),
      env: opts.env,
      home: opts.home,
    });
    for (const c of found.candidates) manifests.push(c.manifest);
  } catch {
    /* Package discovery failed: only owner rules apply. */
  }
  const seen = new Set<string>();
  const rules: ResolvedWorkRule[] = [];
  for (const m of manifests) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    for (const rule of m.ledger?.work ?? []) rules.push({ ...rule, adapterId: m.id });
  }
  rules.sort((a, b) => a.adapterId.localeCompare(b.adapterId));
  return {
    rules,
    fingerprint:
      rules.length === 0 ? "" : createHash("sha256").update(JSON.stringify(rules)).digest("hex"),
  };
}
