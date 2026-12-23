import type { CpuInfo } from "node:os";
import { tmpdir } from "node:os";
import { HostResources } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { HostResourceSampler } from "../src/resources.js";

const GIB = 1024 ** 3;

function core(user: number, idle: number, rest: Partial<CpuInfo["times"]> = {}): CpuInfo {
  return { model: "cpu", speed: 0, times: { user, idle, nice: 0, sys: 0, irq: 0, ...rest } };
}

/** Each call of `cpus` takes the next snapshot; the last one repeats. */
function snapshots(...all: CpuInfo[][]): () => CpuInfo[] {
  return () => (all.length > 1 ? all.shift()! : all[0]!);
}

function sampler(opts: Partial<ConstructorParameters<typeof HostResourceSampler>[0]> = {}) {
  return new HostResourceSampler({
    statePath: "/state",
    now: () => 1000,
    cpus: snapshots([core(100, 100), core(200, 200)], [core(175, 125, { sys: 0 }), core(250, 250)]),
    totalmem: () => 16 * GIB,
    freemem: () => 4 * GIB,
    statfs: async () => ({ bsize: 4096, blocks: 1000, bavail: 250 }),
    wait: async () => {},
    ...opts,
  });
}

describe("HostResourceSampler", () => {
  it("measures a macOS machine across 250 ms", async () => {
    const waits: number[] = [];
    const paths: string[] = [];
    const result = await sampler({
      wait: async (ms) => waits.push(ms),
      statfs: async (path) => {
        paths.push(path);
        return { bsize: 4096, blocks: 1000, bavail: 250 };
      },
    }).sample();
    expect(HostResources.parse(result)).toEqual({
      sampledAt: 1000,
      cpuPct: 62.5,
      cores: 2,
      totalMem: 16 * GIB,
      freeMem: 4 * GIB,
      totalDisk: 4_096_000,
      availableDisk: 1_024_000,
    });
    expect(waits).toEqual([250]);
    expect(paths).toEqual(["/state"]);
    expect(JSON.stringify(result)).not.toContain("/state");
  });

  it("counts Linux interrupt and nice time as busy", async () => {
    const result = await sampler({
      cpus: snapshots([core(0, 0)], [core(10, 50, { nice: 10, sys: 20, irq: 10 })]),
    }).sample();
    expect(result.cpuPct).toBe(50);
    expect(result.cores).toBe(1);
  });

  it("gives null for CPU use when no CPU time passed", async () => {
    const result = await sampler({ cpus: snapshots([core(5, 5)]) }).sample();
    expect(HostResources.parse(result)).toMatchObject({ cpuPct: null, cores: 1 });
  });

  it("gives null only for a failed source's own fields", async () => {
    const fail = () => {
      throw new Error("no");
    };
    const whole = await sampler().sample();
    const cases = [
      [{ cpus: fail }, { cpuPct: null, cores: null }],
      [{ cpus: () => [] }, { cpuPct: null, cores: null }],
      [{ totalmem: fail }, { totalMem: null }],
      [{ totalmem: () => 0 }, { totalMem: null }],
      [{ freemem: () => Number.NaN }, { freeMem: null }],
      [{ statfs: async () => fail() }, { totalDisk: null, availableDisk: null }],
      [
        { statfs: async () => ({ bsize: 4096, blocks: 0, bavail: 0 }) },
        { totalDisk: null, availableDisk: null },
      ],
    ] as const;
    for (const [opts, nulls] of cases) {
      const result = await sampler(opts).sample();
      expect(HostResources.parse(result)).toEqual({ ...whole, ...nulls });
    }
  });

  it("shares one measurement between concurrent callers and for 5 s", async () => {
    let time = 1000;
    let measured = 0;
    const source = sampler({
      now: () => time,
      totalmem: () => {
        measured++;
        return GIB;
      },
    });
    const [a, b] = await Promise.all([source.sample(), source.sample()]);
    expect(b).toBe(a);
    time = 5999;
    expect(await source.sample()).toBe(a);
    expect(measured).toBe(1);
    time = 6000;
    expect((await source.sample()).sampledAt).toBe(6000);
    expect(measured).toBe(2);
  });

  it("reads this machine by default", async () => {
    const result = await new HostResourceSampler({ statePath: tmpdir() }).sample();
    const parsed = HostResources.parse(result);
    expect(parsed.cores).toBeGreaterThan(0);
    expect(parsed.totalMem).toBeGreaterThan(0);
    expect(parsed.totalDisk).toBeGreaterThan(0);
  });
});
