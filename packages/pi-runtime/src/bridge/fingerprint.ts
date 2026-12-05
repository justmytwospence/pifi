import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/*
 * A terminal Pi loads PiFi's terminal extension once, when it starts; a deploy rebuilds the
 * extension on disk but cannot update a Pi that is already running. The extension reports this
 * fingerprint of the code it loaded, and the host compares it with the build it runs, so a
 * session can say when its Pi needs a restart to pick up PiFi updates.
 */

const RELATIVE_IMPORT = /\bfrom\s+["'](\.\/[^"']+\.js)["']/g;

/**
 * SHA-256 over a compiled bridge entry file and every module it imports from its own directory,
 * transitively (the bridge imports nothing else of PiFi's). Throws when a file is missing.
 */
export function bridgeFingerprint(entry: string): string {
  const dir = dirname(entry);
  const seen = new Map<string, string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    const text = readFileSync(join(dir, name), "utf8");
    seen.set(name, text);
    for (const m of text.matchAll(RELATIVE_IMPORT)) visit(m[1]!.slice(2));
  };
  visit(basename(entry));
  const hash = createHash("sha256");
  for (const name of [...seen.keys()].sort()) {
    hash.update(`${name}\0${seen.get(name)}\0`);
  }
  return hash.digest("hex").slice(0, 16);
}

/** `bridgeFingerprint`, or null when it cannot be computed (never throws). */
export function tryBridgeFingerprint(entry: string): string | null {
  try {
    return bridgeFingerprint(entry);
  } catch {
    return null;
  }
}
