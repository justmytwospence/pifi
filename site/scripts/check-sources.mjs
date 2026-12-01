// Every doc in the repository has a page: each docs/*.md and module README is listed in
// src/docs-sources.ts. Needs no build or site dependencies, so the pre-push hook runs it too.
import { readdirSync } from "node:fs";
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
