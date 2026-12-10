import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PROTOCOL_VERSION } from "@pifi/protocol";
import { validRange } from "semver";
import { z } from "zod";

export const MANIFEST_FILE = "pifi-adapter.json";

/** Informational: shown in Settings and session details; the host does not enforce them. */
export const ADAPTER_CAPABILITIES = [
  "toolCards",
  "interactions",
  "panels",
  "progress",
  "subagents",
  "attention",
  "state",
] as const;
export type AdapterCapability = (typeof ADAPTER_CAPABILITIES)[number];

/** Accepted in a manifest and dropped: `commands` had no effect on the host. */
const RETIRED_CAPABILITIES = ["commands"] as const;
const MANIFEST_CAPABILITIES = [...ADAPTER_CAPABILITIES, ...RETIRED_CAPABILITIES] as const;

/** Portable relative paths: reject traversal on both POSIX and Windows hosts. */
const targetEntrypoint = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => {
    if (isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith("\\")) return false;
    let depth = 0;
    for (const part of p.replaceAll("\\", "/").split("/")) {
      if (part === "..") depth--;
      else if (part !== "." && part !== "") depth++;
      if (depth < 0) return false;
    }
    return depth > 0 && !p.includes("\0");
  }, "must stay inside the target component package root");

const relativePath = z
  .string()
  .min(1)
  .refine((p) => !isAbsolute(p), "must be a path relative to the manifest");

const FIELD_PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*){0,3}$/;
const fieldPath = z.string().regex(FIELD_PATH, "a dotted field path of at most four names");

/**
 * Declares that a plugin's own session entries describe agent work (a background job, a
 * pipeline run) which PiFi's Time ledger counts as agent time. Pure data: the host reads session
 * files itself and never runs plugin code for it.
 */
export const LedgerWorkRuleSchema = z
  .object({
    /** Shown as the source of the work, such as "Background jobs". */
    name: z.string().min(1).max(60),
    /** The `customType` of the session entries that carry the work's state. */
    customType: z.string().min(1).max(200),
    /** Path in the entry's `data` to an id that stays the same across the work's records. */
    key: fieldPath,
    label: fieldPath.optional(),
    /** Epoch milliseconds or an ISO string; 0 or absent means it has not started. */
    startedAt: fieldPath,
    /** Epoch milliseconds or an ISO string; absent while the work runs. */
    endedAt: fieldPath,
    /** Only entries whose fields equal these values count. */
    where: z
      .record(z.string().regex(FIELD_PATH), z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
  })
  .strict();
export type LedgerWorkRule = z.infer<typeof LedgerWorkRuleSchema>;

export const AdapterManifestSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, '.', '_' or '-'")
      .max(100),
    version: z.string().min(1),
    target: z.object({
      extension: z.string().min(1),
      versionRange: z.string().refine((r) => validRange(r) !== null, "invalid semver range"),
      testedVersions: z.array(z.string()),
      /** Resolved against the target component, not the adapter/provider directory. */
      entrypoints: z.array(targetEntrypoint).min(1).max(128).optional(),
    }),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    server: relativePath,
    webRenderer: relativePath.nullable(),
    capabilities: z
      .array(z.enum(MANIFEST_CAPABILITIES))
      .transform((c) =>
        c.filter(
          (x): x is AdapterCapability => !(RETIRED_CAPABILITIES as readonly string[]).includes(x),
        ),
      ),
    ledger: z
      .object({ work: z.array(LedgerWorkRuleSchema).max(16) })
      .strict()
      .optional(),
  })
  .strict();
export type AdapterManifest = z.infer<typeof AdapterManifestSchema>;

export class ManifestError extends Error {
  constructor(
    message: string,
    readonly path: string | null,
  ) {
    super(path ? `${path}: ${message}` : message);
    this.name = "ManifestError";
  }
}

/** Validate a manifest object. Throws ManifestError listing every issue. */
export function parseManifest(input: unknown, path: string | null = null): AdapterManifest {
  const r = AdapterManifestSchema.safeParse(input);
  if (r.success) return r.data;
  const issues = r.error.issues
    .map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("; ");
  throw new ManifestError(`invalid adapter manifest: ${issues}`, path);
}

/**
 * Read and validate `pifi-adapter.json`. `pathOrDir` may be the manifest file or the
 * directory containing it. Returns the manifest plus resolved absolute paths.
 */
export async function loadManifest(pathOrDir: string): Promise<{
  manifest: AdapterManifest;
  manifestPath: string;
  dir: string;
  serverPath: string;
  webRendererPath: string | null;
}> {
  const abs = resolve(pathOrDir);
  const manifestPath = abs.endsWith(".json") ? abs : join(abs, MANIFEST_FILE);
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (err) {
    throw new ManifestError(`cannot read manifest (${(err as Error).message})`, manifestPath);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new ManifestError(`manifest is not valid JSON (${(err as Error).message})`, manifestPath);
  }
  const manifest = parseManifest(json, manifestPath);
  const dir = dirname(manifestPath);
  return {
    manifest,
    manifestPath,
    dir,
    serverPath: resolve(dir, manifest.server),
    webRendererPath: manifest.webRenderer ? resolve(dir, manifest.webRenderer) : null,
  };
}
