/**
 * Trusted browser origins. An entry is an exact origin (`https://app.example.com`) or a
 * wildcard whose whole first label is `*` (`https://*.example.com`), which matches exactly one
 * label below the domain: not the apex and not two labels deep.
 */
const EXACT = /^https?:\/\/[^*/]+$/;
const WILDCARD = /^(https?):\/\/\*\.([a-z0-9.-]+)$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function originMatches(pattern: string, origin: string): boolean {
  if (!pattern.includes("*")) return pattern === origin;
  const m = WILDCARD.exec(pattern);
  if (!m) return false;
  const prefix = `${m[1]}://`;
  const suffix = `.${m[2]}`;
  if (!origin.startsWith(prefix) || !origin.endsWith(suffix)) return false;
  const label = origin.slice(prefix.length, origin.length - suffix.length);
  return LABEL.test(label);
}

export function matchesTrustedOrigin(
  trusted: readonly string[],
  origin: string | undefined,
): boolean {
  return !!origin && trusted.some((p) => originMatches(p, origin));
}

/** True for an exact origin or a valid single-label wildcard. */
export function isOriginPattern(value: string): boolean {
  return EXACT.test(value) || WILDCARD.test(value);
}
