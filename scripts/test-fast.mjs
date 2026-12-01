// pnpm test:fast: Vitest on the fast tier's files only. Passing the files, rather than relying on
// --tags-filter alone, keeps Vitest from importing every slow file just to skip it (2-3x faster).
// The tag filter stays as the authoritative selector; extra arguments go to Vitest.
import { spawnSync } from "node:child_process";
import { memberships, scanInventory } from "./check-test-tiers.mjs";

const files = scanInventory()
  .filter((file) => memberships(file).fast)
  .map((file) => file.path);
const { status } = spawnSync(
  "pnpm",
  ["exec", "vitest", "run", "--tags-filter=!slow", ...process.argv.slice(2), ...files],
  { stdio: "inherit" },
);
process.exit(status ?? 1);
