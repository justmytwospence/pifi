import { hostname } from "node:os";
import { clientId } from "../mirror/binding.js";
import type { Env } from "../paths.js";
import type { DriverModule } from "./driver.js";
import { herdrModule } from "./herdr.js";
import { rexModule } from "./rex.js";
import { tmuxModule } from "./tmux.js";
import { zellijModule } from "./zellij.js";

/** The client modules this CLI drives, in detection order. */
export const DRIVERS: DriverModule[] = [herdrModule, zellijModule, rexModule, tmuxModule];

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
 * Which client pane this process runs in. An explicit client wins: `client` (a view a daemon
 * opened says whose it is), then `PIFI_CLIENT_ID` (set by any client module), with the pane from
 * `PIFI_PANE_ID` or that kind's module. Else the first module that detects its multiplexer. Null in
 * a plain terminal.
 */
export async function detectPane(
  env: Env,
  opts: { client?: string | null; machine?: string; drivers?: DriverModule[] } = {},
): Promise<PaneHere | null> {
  const machine = opts.machine ?? hostname();
  const drivers = opts.drivers ?? DRIVERS;
  const explicitPane = env.PIFI_PANE_ID?.trim() || null;
  const m = EXPLICIT_CLIENT_ID.exec(opts.client?.trim() || env.PIFI_CLIENT_ID?.trim() || "");
  if (m) {
    const [, kind, name, at] = m;
    const module = driverFor(kind!, drivers);
    const found = explicitPane ? null : await module?.detect(env).catch(() => null);
    return {
      module,
      clientId: clientId(kind!, name!, at ?? machine),
      name: name!,
      paneId: explicitPane ?? found?.paneId ?? null,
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
