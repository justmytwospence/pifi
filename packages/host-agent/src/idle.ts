import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CoordinatorLink } from "./link.js";

const execFileP = promisify(execFile);

export const ACTIVITY_INTERVAL_MS = 15_000;

/** Milliseconds since the last keyboard or pointer input, from `ioreg -c IOHIDSystem` output. */
export function parseHidIdleMs(ioreg: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioreg);
  return m ? Math.floor(Number(m[1]) / 1e6) : null;
}

/** System-wide input idle time (macOS only); null when unknown. */
export async function systemIdleMs(): Promise<number | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileP("ioreg", ["-c", "IOHIDSystem", "-d", "4"], {
      timeout: 2000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return parseHidIdleMs(stdout);
  } catch {
    return null;
  }
}

/**
 * Tell the coordinator how long this machine has been idle, so working anywhere on it (herdr, an
 * editor, the browser) counts as being at a desktop. Reports on connect and every interval.
 */
export function startActivityReports(
  link: Pick<CoordinatorLink, "sendActivity" | "events">,
  read: () => Promise<number | null> = systemIdleMs,
  everyMs = ACTIVITY_INTERVAL_MS,
): { stop(): void } {
  const report = () => {
    void read()
      .then((ms) => {
        if (ms !== null) link.sendActivity(ms);
      })
      .catch(() => undefined);
  };
  const timer = setInterval(report, everyMs);
  timer.unref?.();
  link.events.on("welcome", report);
  return {
    stop() {
      clearInterval(timer);
      link.events.off("welcome", report);
    },
  };
}
