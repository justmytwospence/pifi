// Writes docs/schema/pifi-config.schema.json from the pifi.yaml schema in @pifi/protocol, so
// editors can complete and check the file (`# yaml-language-server: $schema=<url>` on its first
// line). Run after `tsc -b`: `pnpm schema`. A protocol test fails when the committed file is stale.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configJsonSchema } from "../packages/protocol/dist/index.js";

const path = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../docs/schema/pifi-config.schema.json",
);
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
console.log(`wrote ${path}`);
