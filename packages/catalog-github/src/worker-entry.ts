import { runCatalogWorker } from "./worker.js";

function parseDataDir(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--data-dir" && argv[i + 1]) return argv[i + 1]!;
    if (argv[i]!.startsWith("--data-dir=")) {
      const value = argv[i]!.slice("--data-dir=".length);
      if (value) return value;
    }
  }
  throw new Error("Catalog worker requires --data-dir <dir>");
}

await runCatalogWorker(parseDataDir(process.argv.slice(2)));
