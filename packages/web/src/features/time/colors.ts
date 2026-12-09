/** Well-separated hues: neighbours in a legend should not look alike. */
const GROUP_PALETTE = [
  "hsl(222 85% 62%)",
  "hsl(160 60% 45%)",
  "hsl(28 90% 56%)",
  "hsl(285 65% 62%)",
  "hsl(190 75% 46%)",
  "hsl(345 78% 60%)",
  "hsl(85 55% 46%)",
  "hsl(48 90% 50%)",
  "hsl(250 55% 70%)",
  "hsl(12 75% 55%)",
  "hsl(175 55% 38%)",
  "hsl(315 60% 55%)",
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

let order = new Map<string, number>();

/**
 * Give the known projects and hosts their colors in a fixed order, so neighbours never share one
 * until the palette runs out. Keys not listed fall back to a hash of their name.
 */
export function setGroupOrder(keys: string[]): void {
  order = new Map(keys.map((k, i) => [k, i]));
}

/** A stable color for a project or host; unassigned work is neutral. */
export function groupColor(key: string, label: string): string {
  if (key === "unassigned") return "var(--pifi-subtle)";
  const i = order.get(key) ?? hash(label);
  return GROUP_PALETTE[i % GROUP_PALETTE.length]!;
}

/** Series colors for models, in order. */
export const MODEL_COLORS = [
  "hsl(222 90% 68%)",
  "hsl(268 80% 72%)",
  "hsl(190 70% 58%)",
  "hsl(150 60% 55%)",
  "hsl(38 90% 62%)",
  "hsl(340 75% 68%)",
];

/** Pi's thinking levels, lowest effort first. */
export const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Where a level sorts: known levels in order, other names after them, `unknown` last. */
export function effortRank(k: string): number {
  if (k === "unknown") return EFFORT_ORDER.length + 1;
  const i = EFFORT_ORDER.indexOf(k);
  return i < 0 ? EFFORT_ORDER.length : i;
}

export function effortLabel(k: string): string {
  if (k === "unknown") return "Not recorded";
  if (k === "xhigh") return "Extra high";
  return k.charAt(0).toUpperCase() + k.slice(1);
}

/** Higher effort reads darker. */
export function effortColor(k: string): string {
  if (k === "unknown") return "var(--pifi-subtle)";
  const i = EFFORT_ORDER.indexOf(k);
  if (i < 0) return "hsl(190 60% 55%)";
  return EFFORT_COLORS[i]!;
}

/**
 * A heat ramp, one clearly different hue per level so neighbours never blur: cool and pale for
 * little effort, through amber and orange, to crimson and deep purple for the most.
 */
const EFFORT_COLORS = [
  "hsl(205 20% 68%)", // off
  "hsl(190 65% 55%)", // minimal
  "hsl(160 55% 45%)", // low
  "hsl(45 90% 52%)", // medium
  "hsl(22 90% 55%)", // high
  "hsl(348 78% 52%)", // xhigh
  "hsl(285 60% 42%)", // max
];
