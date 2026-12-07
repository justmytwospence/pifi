import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

let cached: string | null | undefined;

/**
 * A hash of this machine's boot ID: the same for every process and container on one running
 * machine (Linux shares /proc/sys/kernel/random/boot_id across containers), different elsewhere.
 * The coordinator compares it with its own to find the host on its machine. Keep in step with
 * packages/coordinator/src/machine.ts.
 */
export function machineId(): string | null {
  if (cached !== undefined) return cached;
  let raw: string | null = null;
  try {
    if (process.platform === "linux") {
      raw = readFileSync("/proc/sys/kernel/random/boot_id", "utf8");
    } else if (process.platform === "darwin") {
      raw = execFileSync("sysctl", ["-n", "kern.bootsessionuuid"], {
        encoding: "utf8",
        timeout: 2000,
      });
    }
  } catch {
    raw = null;
  }
  raw = raw?.trim() || null;
  cached = raw
    ? createHash("sha256").update(`pifi-machine:${raw}`).digest("hex").slice(0, 32)
    : null;
  return cached;
}
