// @vitest-environment happy-dom
import type { HostResources as Sample } from "@pifi/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../src/sync/api", async (original) => ({
  ...(await original<typeof import("../src/sync/api")>()),
  apiGet: mock.get,
}));

import { HostResources, resourceFacts } from "../src/features/host-activity/HostResources";
import { ApiClientError } from "../src/sync/api";
import { useSyncStore } from "../src/sync/store";

const GB = 1024 ** 3;
const sample = (over: Partial<Sample> = {}): Sample => ({
  sampledAt: 1,
  cpuPct: 12.4,
  cores: 8,
  totalMem: 64 * GB,
  freeMem: 40 * GB,
  totalDisk: 500 * GB,
  availableDisk: 200 * GB,
  ...over,
});
const host = (over: object = {}) =>
  useSyncStore.setState({
    hosts: { h: { id: "h", connectivity: "connected", platform: "linux", ...over } as never },
  });
const visibility = (state: string) => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  mock.get.mockReset().mockResolvedValue(sample());
  host();
  visibility("visible");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("resourceFacts", () => {
  const pressure = (s: Partial<Sample>, platform = "linux") =>
    resourceFacts(sample(s), platform).flatMap((f) => f.pressure ?? []);

  it("hints at each limit on its own", () => {
    expect(pressure({})).toEqual([]);
    expect(pressure({ cpuPct: 90 })).toEqual(["CPU busy"]);
    expect(pressure({ freeMem: 6 * GB })).toEqual(["Memory low"]);
    expect(pressure({ availableDisk: 49 * GB })).toEqual(["Disk low"]);
  });

  it("does not call a Mac short of memory for using it as cache", () => {
    expect(pressure({ freeMem: 1 * GB }, "darwin")).toEqual([]);
    expect(resourceFacts(sample(), "darwin")[1]!.text).toBe(
      "Memory 24 of 64 GB non-free, with caches",
    );
  });

  it("leaves out what is not known instead of showing zero", () => {
    const s = sample({ cpuPct: null, totalMem: null, freeMem: null, availableDisk: null });
    expect(resourceFacts(s, "linux")).toEqual([]);
  });
});

describe("HostResources", () => {
  it("measures every 15 seconds while it can be seen, and not otherwise", async () => {
    const { unmount } = render(<HostResources hostId="h" compact />);
    await pass(0);
    expect(screen.getByTestId("host-resources").textContent).toContain("CPU 12% of 8 cores");
    expect(mock.get).toHaveBeenCalledTimes(1);
    await pass(15_000);
    expect(mock.get).toHaveBeenCalledTimes(2);
    act(() => visibility("hidden"));
    await pass(120_000);
    expect(mock.get).toHaveBeenCalledTimes(2);
    act(() => visibility("visible"));
    await pass(0);
    expect(mock.get).toHaveBeenCalledTimes(3);
    unmount();
    await pass(60_000);
    expect(mock.get).toHaveBeenCalledTimes(3);
  });

  it("stops warning once a sample is old, and says how old it is", async () => {
    mock.get.mockResolvedValueOnce(sample({ cpuPct: 97 }));
    mock.get.mockRejectedValue(new ApiClientError("timeout", "no answer", 504));
    render(<HostResources hostId="h" compact />);
    await pass(0);
    expect(screen.getByText(/CPU busy/).className).toContain("text-warning");
    await pass(61_000);
    expect(screen.queryByText(/CPU busy/)).toBeNull();
    expect(screen.getByText(/^As of/)).toBeTruthy();
  });

  it("asks an older host once, and an offline one never", async () => {
    mock.get.mockRejectedValue(new ApiClientError("unsupported_capability", "old", 501));
    render(<HostResources hostId="h" />);
    await pass(120_000);
    expect(screen.getByText("Stats unavailable")).toBeTruthy();
    expect(mock.get).toHaveBeenCalledTimes(1);
    act(() => host({ connectivity: "unreachable" }));
    await pass(60_000);
    expect(mock.get).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Stats unavailable")).toBeTruthy();
  });
});
