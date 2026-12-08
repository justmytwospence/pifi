// The walkthrough clips live in the repository, so each one has a size budget and a caption track.
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 6 * 1024 * 1024;
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "media");
const problems = [];
for (const file of existsSync(dir) ? readdirSync(dir) : []) {
  if (!file.endsWith(".webm")) continue;
  const size = statSync(join(dir, file)).size;
  if (size > MAX_BYTES)
    problems.push(`${file} is ${(size / 1048576).toFixed(1)} MB; the budget is 6 MB`);
  if (!existsSync(join(dir, file.replace(/\.webm$/, ".vtt"))))
    problems.push(`${file} has no .vtt caption file`);
}
if (problems.length) {
  console.error(`[media] ${problems.join("\n[media] ")}`);
  process.exit(1);
}
console.log("[media] clips are within budget and captioned");
