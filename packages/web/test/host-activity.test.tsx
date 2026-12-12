// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostActivityButton,
  HostActivityContent,
} from "../src/features/host-activity/HostActivity";
import { ApiClientError } from "../src/sync/api";
import type { SyncStore } from "../src/sync/store";

const mock = vi.hoisted(() => ({ get: vi.fn(), state: {} as SyncStore }));
vi.mock("../src/sync/store", () => ({
  useSyncStore: (selector: (state: SyncStore) => unknown) => selector(mock.state),
}));
vi.mock("../src/sync/api", async (original) => ({
  ...(await original<typeof import("../src/sync/api")>()),
  apiGet: mock.get,
}));

const view = {
  version: 1,
  sampledAt: Date.now(),
  memory: "normal",
  partial: false,
  jobs: [
    {
      id: "one",
      ownerKey: "a".repeat(64),
      project: "Project",
      label: "Build",
      state: "queued",
      load: "legacy",
      submittedAt: Date.now(),
      reason: "CPU busy",
    },
  ],
};
beforeEach(() => {
  mock.state = {
    hosts: {
      mac: { connectivity: "connected", revokedAt: null },
      nuc: { connectivity: "connected", revokedAt: null },
    },
  } as unknown as SyncStore;
  mock.get.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("host activity", () => {
  it("fetches only on mount and expands read-only details", async () => {
    mock.get.mockResolvedValue({ state: "available", ageMs: 0, view });
    const ui = render(<HostActivityContent hostId="mac" />);
    await screen.findByText(/Project · Build/);
    expect(mock.get).toHaveBeenCalledWith(
      "/api/hosts/mac/activity",
      undefined,
      expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByRole("button", { name: /Project · Build/ }));
    expect(screen.getByText("Reason: CPU busy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /stop|rerun|logs/i })).toBeNull();
    ui.unmount();
  });

  it("discards an old host response after switching", async () => {
    let resolve!: (value: unknown) => void;
    mock.get
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValueOnce({ state: "stale" });
    const ui = render(<HostActivityContent hostId="mac" />);
    ui.rerender(<HostActivityContent hostId="nuc" />);
    expect((mock.get.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    await screen.findByText("No recent host data");
    resolve({ state: "available", ageMs: 0, view });
    await waitFor(() => expect(screen.queryByText(/Project · Build/)).toBeNull());
  });

  it.each([-86400000, 86400000])("ignores browser clock offset %i", async (offset) => {
    vi.spyOn(Date, "now").mockReturnValue(view.sampledAt + offset);
    mock.get.mockResolvedValue({ state: "available", ageMs: 2000, view });
    render(<HostActivityContent hostId="mac" />);
    await screen.findByText(/Project · Build/);
    expect(screen.getByText(/updated 2s ago/)).toBeTruthy();
  });

  it("expires a sample while the next request is stalled and clears selection", async () => {
    vi.useFakeTimers();
    mock.get
      .mockResolvedValueOnce({ state: "available", ageMs: 9000, view })
      .mockImplementationOnce(() => new Promise(() => {}));
    render(<HostActivityContent hostId="mac" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Project · Build/ }));
    expect(screen.getByText("Reason: CPU busy")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(mock.get).toHaveBeenCalledTimes(2);
    expect(screen.getByText("No recent host data")).toBeTruthy();
  });

  it("includes fetch time in the received age", async () => {
    vi.useFakeTimers();
    let resolve!: (value: unknown) => void;
    mock.get.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(<HostActivityContent hostId="mac" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await act(async () => resolve({ state: "available", ageMs: 14000, view }));
    expect(screen.getByText("No recent host data")).toBeTruthy();
    expect(screen.queryByText(/Project · Build/)).toBeNull();
  });

  it.each([401, 403, 404])("does not retry terminal status %i", async (status) => {
    vi.useFakeTimers();
    mock.get.mockRejectedValue(new ApiClientError("http", "denied", status));
    render(<HostActivityContent hostId="mac" />);
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(mock.get).toHaveBeenCalledTimes(1);
  });

  it("retries unsupported capability on the next poll", async () => {
    vi.useFakeTimers();
    mock.get
      .mockRejectedValueOnce(new ApiClientError("unsupported_capability", "unsupported", 400))
      .mockResolvedValueOnce({ state: "available", ageMs: 0, view });
    render(<HostActivityContent hostId="mac" />);
    await act(async () => {});
    expect(screen.getByText("Host activity unavailable")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText(/Project · Build/)).toBeTruthy();
  });

  it("cancels on hidden and discards late responses", async () => {
    let resolve!: (value: unknown) => void;
    mock.get.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(<HostActivityContent hostId="mac" />);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    expect((mock.get.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    await act(async () => resolve({ state: "available", ageMs: 0, view }));
    expect(screen.queryByText(/Project · Build/)).toBeNull();
  });

  it("requires another click after changing hosts", async () => {
    mock.get.mockResolvedValue({ state: "available", ageMs: 0, view });
    const ui = render(<HostActivityButton hostId="mac" />);
    fireEvent.click(screen.getByRole("button", { name: "Host queue" }));
    await screen.findByText(/Project · Build/);
    ui.rerender(<HostActivityButton hostId="nuc" />);
    expect(mock.get).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Project · Build/)).toBeNull();
  });

  it("clears displayed data on disconnect", async () => {
    mock.get.mockResolvedValue({ state: "available", ageMs: 0, view });
    const ui = render(<HostActivityContent hostId="mac" />);
    await screen.findByText(/Project · Build/);
    mock.state = {
      hosts: { mac: { connectivity: "offline", revokedAt: null } },
    } as unknown as SyncStore;
    ui.rerender(<HostActivityContent hostId="mac" />);
    expect(screen.getByText("Host activity unavailable")).toBeTruthy();
    expect(screen.queryByText(/Project · Build/)).toBeNull();
  });
});
