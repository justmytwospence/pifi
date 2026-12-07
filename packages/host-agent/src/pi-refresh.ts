import type { PiRefresh } from "@pifi/protocol";

/**
 * How a live Pi can be brought up to date; null when it is not live. `canReload`: its bridge can
 * reload Pi and loads the current PiFi build when it does (older bridges reload the code Pi first
 * loaded). A Pi the user started is never restarted by PiFi, only reloaded.
 */
export function piRefreshOf(p: {
  live: boolean;
  external: boolean;
  terminal: boolean;
  canReload: boolean;
}): PiRefresh | null {
  if (!p.live) return null;
  if (p.terminal && p.canReload) return "reload";
  return p.external ? "manual" : "restart";
}
