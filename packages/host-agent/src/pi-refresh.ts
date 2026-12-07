import type { PiRefresh } from "@pifi/protocol";

/** How a live Pi can be brought up to date; null when it is not live. */
export function piRefreshOf(p: {
  live: boolean;
  external: boolean;
  terminal: boolean;
  canReload: boolean;
}): PiRefresh | null {
  if (!p.live) return null;
  if (p.external) return "manual";
  return p.terminal && p.canReload ? "reload" : "restart";
}
