import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/*
 * A terminal Pi loads PiFi's terminal extension once, when it starts; a deploy rebuilds the
 * extension on disk but cannot update a Pi that is already running. The extension reports this
 * fingerprint of the code it loaded, and the host compares it with the build it runs, so a
 * session can say when its Pi needs a restart to pick up PiFi updates.
 *
 * Pi's /reload runs the extension's factory again, but Node caches ES modules by URL, so the
 * factory and everything it imports stay the code Pi first loaded. `freshBridgeCopy` copies the
 * current build to a directory named by its fingerprint, whose new URLs Node loads afresh.
 */

const RELATIVE_IMPORT = /\bfrom\s+["'](\.\/[^"']+\.js)["']/g;

/**
 * A compiled bridge entry file and every module it imports from its own directory, transitively
 * (the bridge imports nothing else of PiFi's), by file name. Throws when a file is missing.
 */
function bridgeSources(entry: string): Map<string, string> {
  const dir = dirname(entry);
  const seen = new Map<string, string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    const text = readFileSync(join(dir, name), "utf8");
    seen.set(name, text);
    for (const m of text.matchAll(RELATIVE_IMPORT)) visit(m[1]!.slice(2));
  };
  visit(basename(entry));
  return seen;
}

function fingerprintOf(sources: Map<string, string>): string {
  const hash = createHash("sha256");
  for (const name of [...sources.keys()].sort()) {
    hash.update(`${name}\0${sources.get(name)}\0`);
  }
  return hash.digest("hex").slice(0, 16);
}

/** SHA-256 over `bridgeSources(entry)`. Throws when a file is missing. */
export function bridgeFingerprint(entry: string): string {
  return fingerprintOf(bridgeSources(entry));
}

/** `bridgeFingerprint`, or null when it cannot be computed (never throws). */
export function tryBridgeFingerprint(entry: string): string | null {
  try {
    return bridgeFingerprint(entry);
  } catch {
    return null;
  }
}

/** Where fresh copies go: the user's cache directory, never a shared temp directory. */
export function bridgeCopyRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pifi", "bridge");
}

/**
 * When the bridge on disk at `entry` differs from the `loaded` fingerprint, the path of the
 * same entry in a copy of the current build (written once per fingerprint, atomically); null
 * when it is the loaded code. Throws when the build cannot be read or copied.
 */
export function freshBridgeCopy(
  entry: string,
  loaded: string,
  root: string = bridgeCopyRoot(),
): string | null {
  const sources = bridgeSources(entry);
  const fingerprint = fingerprintOf(sources);
  if (fingerprint === loaded) return null;
  const dir = join(root, fingerprint);
  const target = join(dir, basename(entry));
  if (existsSync(target)) return target;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const tmp = mkdtempSync(join(root, `.${fingerprint}-`));
  try {
    for (const [name, text] of sources) writeFileSync(join(tmp, name), text);
    writeFileSync(join(tmp, "package.json"), '{ "type": "module" }\n');
    renameSync(tmp, dir);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    // Another Pi wrote the same copy first.
    if (!existsSync(target)) throw error;
  }
  return target;
}
