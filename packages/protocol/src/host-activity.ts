import { z } from "zod";

export const HOST_ACTIVITY_MAX_BYTES = 256 * 1024;
export const HOST_ACTIVITY_TTL_MS = 15_000;
const MAX_JOBS = 256;
const integer = z.number().int().nonnegative();
const positiveInteger = z.number().int().positive();
const rate = z.number().nonnegative();

// Mirrors the suite's portable display schema. Explicit names are not secret detection.
const plainText = (max: number) =>
  z
    .string()
    .refine(
      (s) =>
        s.length > 0 &&
        s.length <= max * 2 &&
        [...s].length <= max &&
        s === s.normalize("NFC") &&
        /^[\p{L}\p{N} ._:+-]+$/u.test(s) &&
        !/(?:https?:|www\.|[\w.+-]+@[\w.-]+|[A-Za-z0-9_-]{32,})/i.test(s),
      { error: "Invalid plain display text", abort: true },
    );
const name = plainText(48).refine(
  (s) =>
    s === s.normalize("NFKC") &&
    !/\.\.|(?:https?|ftp):|\b(?:token|secret|password|apikey|api-key)\b/i.test(s) &&
    !/\b[\p{L}\p{N}_+-]{24,}\b/u.test(s) &&
    !/^(?:bash|sh|zsh|env|sudo|npm|npx|pnpm|yarn|node|python\d*|pip|uv|make|cargo|git|docker)\b/i.test(
      s,
    ) &&
    !/(?:^|\s)--?[\p{L}\p{N}]/u.test(s),
  "Invalid project or job name",
);

export const HostActivityRow = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  ownerKey: z.string().regex(/^[0-9a-f]{64}$/),
  project: name,
  label: name,
  state: z.enum(["running", "queued", "finishing"]),
  load: z.enum(["unmanaged", "legacy", "bulk", "bounded"]),
  submittedAt: integer,
  startedAt: integer.optional(),
  workers: positiveInteger.optional(),
  cores: rate.optional(),
  fraction: rate.max(1).optional(),
  progressAt: integer.optional(),
  etaAt: integer.optional(),
  reason: plainText(128).optional(),
  ahead: integer.optional(),
  earlier: integer.optional(),
});
export type HostActivityRow = z.infer<typeof HostActivityRow>;

// Bound the list before validating individual rows in an untrusted host receipt.
const jobs = z
  .custom<unknown[]>(
    (value) => Array.isArray(value) && value.length <= MAX_JOBS,
    "Invalid host activity job list",
  )
  .pipe(z.array(HostActivityRow));

export const HostActivityV1 = z
  .strictObject({
    version: z.literal(1),
    sampledAt: integer,
    cpuCount: positiveInteger.optional(),
    busyPercent: rate.max(100).optional(),
    memory: z.enum(["normal", "warning", "critical", "unknown"]),
    piCores: rate.optional(),
    otherCores: rate.optional(),
    budget: positiveInteger.optional(),
    laneWidth: positiveInteger.optional(),
    partial: z.boolean(),
    jobs,
  })
  .superRefine((view, ctx) => {
    if (new Set(view.jobs.map((job) => job.id.toLowerCase())).size !== view.jobs.length) {
      ctx.addIssue({ code: "custom", path: ["jobs"], message: "Duplicate job ID" });
    }
    if (exceedsByteLimit(JSON.stringify(view))) {
      ctx.addIssue({ code: "custom", message: "Host activity exceeds size limit" });
    }
  });
export type HostActivityV1 = z.infer<typeof HostActivityV1>;

function exceedsByteLimit(text: string): boolean {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > HOST_ACTIVITY_MAX_BYTES) return true;
  }
  return false;
}

/** This result is live only; it does not belong in any synchronized entity or event. */
export const HostActivityResult = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("available"),
    ageMs: integer.max(HOST_ACTIVITY_TTL_MS),
    view: HostActivityV1,
  }),
  z.strictObject({ state: z.literal("unavailable") }),
  z.strictObject({ state: z.literal("stale") }),
]);
export type HostActivityResult = z.infer<typeof HostActivityResult>;
