// Every doc in the repository has a page: each docs/*.md and module README is listed in
// src/docs-sources.ts. Needs no build or site dependencies, so the pre-push hook runs it too.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DOC_SOURCES, REPO_ROOT } from "../src/docs-sources.ts";

const listed = new Set(DOC_SOURCES.map((d) => d.path));
const docs = [
  ...readdirSync(join(REPO_ROOT, "docs"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => `docs/${f}`),
  ...readdirSync(join(REPO_ROOT, "modules")).map((d) => `modules/${d}/README.md`),
];
const missing = docs.filter((doc) => !listed.has(doc));
if (missing.length) {
  for (const doc of missing) console.error(`${doc} is not in site/src/docs-sources.ts`);
  process.exit(1);
}
console.log(`site sources ok: ${docs.length} docs`);

// The supported Pi range lives in one place. A doc that spells out a range with another upper bound,
// or lists "Pi 1.4 or 1.5"-style versions, has fallen behind it (link to compatibility.md instead).
const protocol = readFileSync(join(REPO_ROOT, "packages", "protocol", "src", "index.ts"), "utf8");
const range = /PI_SUPPORTED_RANGE = "([^"]+)"/.exec(protocol)?.[1];
const upper = range && /<(\d+\.\d+\.\d+)/.exec(range)?.[1];
if (!range || !upper) {
  console.error("packages/protocol/src/index.ts no longer declares PI_SUPPORTED_RANGE");
  process.exit(1);
}
const prose = [
  "README.md",
  ...docs.filter(
    (d) =>
      d !== "docs/compatibility.md" &&
      !/^docs\/(spec|acceptance-report|roadmap|sources)\.md$/.test(d),
  ),
];
const stale = [];
for (const file of prose) {
  readFileSync(join(REPO_ROOT, file), "utf8")
    .split("\n")
    .forEach((line, i) => {
      for (const m of line.matchAll(/>=1\.\d+\.\d+ <(1\.\d+\.\d+)/g)) {
        if (m[1] !== upper)
          stale.push(
            `${file}:${i + 1}: Pi range "${m[0]}" disagrees with PI_SUPPORTED_RANGE (${range})`,
          );
      }
      const versions = /\bPi `?\d+\.\d+(\.\d+)?`? or \d+\.\d+/.exec(line);
      if (versions)
        stale.push(
          `${file}:${i + 1}: hand-typed Pi versions "${versions[0]}"; link to compatibility.md instead`,
        );
    });
}
// The policy range is declared once (PI_POLICY_RANGE); the supervisor must not hard-code a version pattern.
const supervisor = readFileSync(
  join(REPO_ROOT, "packages", "host-agent", "src", "supervisor.ts"),
  "utf8",
);
supervisor.split("\n").forEach((line, i) => {
  if (/1\\\.\[5-9\]/.test(line))
    stale.push(
      `packages/host-agent/src/supervisor.ts:${i + 1}: hard-coded Pi version pattern; use supportsPolicies (PI_POLICY_RANGE)`,
    );
});
if (stale.length) {
  for (const s of stale) console.error(s);
  process.exit(1);
}
console.log(`Pi range ok: ${range}`);
