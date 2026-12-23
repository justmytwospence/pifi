import { statfs } from "node:fs/promises";
import { type CpuInfo, cpus, freemem, totalmem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { HostResources } from "@pifi/protocol";

/** CPU use is the busy share of the CPU time that passes across this interval. */
const CPU_INTERVAL_MS = 250;
/** Every viewer of a host shares one measurement for this long. */
const CACHE_MS = 5000;

type VolumeStats = { bsize: number; blocks: number; bavail: number };

/**
 * One measurement of this machine. A source that fails leaves its own fields null, never zero,
 * so the web says it does not know instead of showing an idle or full machine.
 */
export class HostResourceSampler {
  private readonly statePath: string;
  private readonly now: () => number;
  private readonly cpus: () => CpuInfo[];
  private readonly totalmem: () => number;
  private readonly freemem: () => number;
  private readonly statfs: (path: string) => Promise<VolumeStats>;
  private readonly wait: (ms: number) => Promise<unknown>;
  private last: HostResources | null = null;
  private sampling: Promise<HostResources> | null = null;

  constructor(opts: {
    /** A path on the volume that holds the host agent's state; never sent anywhere. */
    statePath: string;
    now?: () => number;
    cpus?: () => CpuInfo[];
    totalmem?: () => number;
    freemem?: () => number;
    statfs?: (path: string) => Promise<VolumeStats>;
    wait?: (ms: number) => Promise<unknown>;
  }) {
    this.statePath = opts.statePath;
    this.now = opts.now ?? Date.now;
    this.cpus = opts.cpus ?? cpus;
    this.totalmem = opts.totalmem ?? totalmem;
    this.freemem = opts.freemem ?? freemem;
    this.statfs = opts.statfs ?? statfs;
    this.wait = opts.wait ?? delay;
  }

  sample(): Promise<HostResources> {
    const age = this.last ? this.now() - this.last.sampledAt : null;
    if (this.last && age !== null && age >= 0 && age < CACHE_MS) return Promise.resolve(this.last);
    this.sampling ??= this.measure().finally(() => {
      this.sampling = null;
    });
    return this.sampling;
  }

  private async measure(): Promise<HostResources> {
    const [cpu, disk] = await Promise.all([this.cpu(), this.disk()]);
    const total = bytes(this.totalmem);
    this.last = {
      sampledAt: Math.floor(this.now()),
      ...cpu,
      // No machine has no memory: zero is a source that could not tell.
      totalMem: total || null,
      freeMem: bytes(this.freemem),
      ...disk,
    };
    return this.last;
  }

  private async cpu(): Promise<Pick<HostResources, "cpuPct" | "cores">> {
    let cores: number | null = null;
    try {
      const before = this.cpus();
      cores = before.length || null;
      await this.wait(CPU_INTERVAL_MS);
      const after = this.cpus();
      cores = after.length || null;
      if (after.length !== before.length) return { cpuPct: null, cores };
      const start = cpuTime(before);
      const end = cpuTime(after);
      const total = end.total - start.total;
      const busy = total - (end.idle - start.idle);
      const pct = total > 0 ? (busy / total) * 100 : Number.NaN;
      return { cpuPct: Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : null, cores };
    } catch {
      return { cpuPct: null, cores };
    }
  }

  private async disk(): Promise<Pick<HostResources, "totalDisk" | "availableDisk">> {
    try {
      const fs = await this.statfs(this.statePath);
      const total = bytes(() => fs.blocks * fs.bsize);
      // A volume of no size is one that does not report its size.
      if (!total) return { totalDisk: null, availableDisk: null };
      return { totalDisk: total, availableDisk: bytes(() => fs.bavail * fs.bsize) };
    } catch {
      return { totalDisk: null, availableDisk: null };
    }
  }
}

function cpuTime(cores: CpuInfo[]): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const { times } of cores) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** A byte count from `read`, or null when it fails or gives something else. */
function bytes(read: () => number): number | null {
  try {
    const value = Math.floor(read());
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}
