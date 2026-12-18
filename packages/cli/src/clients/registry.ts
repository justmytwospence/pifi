import { hostname } from "node:os";
import { clientId } from "../mirror/binding.js";
import type { Env } from "../paths.js";
import type { DriverModule } from "./driver.js";
import { herdrModule } from "./herdr.js";
import { tmuxModule } from "./tmux.js";

/** The client modules this CLI drives, in detection order. */
export const DRIVERS: DriverModule[] = [herdrModule, tmuxModule];

export function driverFor(kind: string, drivers: DriverModule[] = DRIVERS): DriverModule | null {
  return drivers.find((d) => d.kind === kind) ?? null;
}

/** The multiplexer pane this process runs in, as a PiFi client. */
export interface PaneHere {
  /** Null for a client a third-party module names (`PIFI_CLIENT_ID`) that this CLI cannot drive. */
  module: DriverModule | null;
  clientId: string;
  name: string;
  paneId: string | null;
}

const EXPLICIT_CLIENT_ID = /^([a-z][a-z0-9-]{0,31}):([^\s@]+)(?:@([^\s@]+))?$/;

/**
 * Which client pane this process runs in: `PIFI_CLIENT_ID` and `PIFI_PANE_ID` (set by any client
 * module) win, else the first module that detects its multiplexer. Null in a plain terminal.
 */
export async function detectPane(
  env: Env,
  machine: string = hostname(),
  drivers: DriverModule[] = DRIVERS,
): Promise<PaneHere | null> {
  const explicitPane = env.PIFI_PANE_ID?.trim() || null;
  const m = EXPLICIT_CLIENT_ID.exec(env.PIFI_CLIENT_ID?.trim() ?? "");
  if (m) {
    const [, kind, name, at] = m;
    return {
      module: driverFor(kind!, drivers),
      clientId: clientId(kind!, name!, at ?? machine),
      name: name!,
      paneId: explicitPane,
    };
  }
  for (const module of drivers) {
    const found = await module.detect(env).catch(() => null);
    if (!found) continue;
    return {
      module,
      clientId: clientId(module.kind, found.name, machine),
      name: found.name,
      paneId: explicitPane ?? found.paneId,
    };
  }
  return null;
}
