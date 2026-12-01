import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { LATEST_MIGRATION } from "../src/db/index.js";

it("the highest migration file number is LATEST_MIGRATION (CI labels the image with it)", () => {
  const dir = fileURLToPath(new URL("../src/db/migrations", import.meta.url));
  const levels = readdirSync(dir)
    .map((f) => /^0*(\d+)_/.exec(f)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  expect(Math.max(...levels)).toBe(LATEST_MIGRATION);
});
