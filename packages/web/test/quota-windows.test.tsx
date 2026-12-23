// @vitest-environment happy-dom
import type { QuotaAccount, QuotaForecast, QuotaForecastWindow } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("../src/sync/api", async (original) => ({
  ...(await original<typeof import("../src/sync/api")>()),
  apiGet: api.get,
  apiPut: api.put,
}));

import {
  fmtSpan,
  forecastText,
  linkableHosts,
  QuotaWindows,
  withLink,
  withoutLink,
} from "../src/features/time/QuotaWindows";
import { clearResourceCache } from "../src/lib/useResource";
import { ApiClientError } from "../src/sync/api";
import { useSyncStore } from "../src/sync/store";

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const win = (over: Partial<QuotaForecastWindow> = {}): QuotaForecastWindow => ({
  key: "week",
  label: "Week",
  usedPct: 40,
  observedAt: NOW - 60_000,
  resetAt: NOW + 5 * H,
  ratePerHour: 20,
  exhaustsAt: NOW + 3 * H,
  state: "runs_out",
  ...over,
});
const account = (id: string, over: Partial<QuotaAccount> = {}): QuotaAccount => ({
  id,
  provider: "anthropic",
  source: "pi",
  hostIds: [id],
  identity: "unverified",
  windows: [win()],
  ...over,
});
const forecast = (accounts: QuotaAccount[], over: Partial<QuotaForecast> = {}): QuotaForecast => ({
  generatedAt: NOW,
  revision: "r1",
  links: [],
  accounts,
  ...over,
});

beforeEach(() => {
  clearResourceCache();
  vi.clearAllMocks();
  useSyncStore.setState({
    hosts: { mac: { id: "mac", name: "Mac" } as never, nuc: { id: "nuc", name: "NUC" } as never },
  });
});
afterEach(cleanup);

describe("what a limit says", () => {
  it("estimates only where there is an estimate", () => {
    const say = (state: QuotaForecastWindow["state"]) => forecastText(win({ state }), NOW);
    expect(say("runs_out")).toBe("At this pace, runs out in 3h 00m");
    expect(say("likely_to_last")).toBe("Likely to last");
    expect(say("limit_reached")).toBe("Limit reached");
    expect(say("no_recent_burn")).toBe("No recent burn");
    expect(say("collecting")).toBe("Collecting readings");
    expect(say("reset_unknown")).toBe("Reset unknown");
    expect(say("stale")).toBe("Stale");
    expect(say("awaiting_reset")).toBe("Awaiting reset update");
  });

  it("gives spans at the precision that matters", () => {
    expect([12 * 60_000, 3.5 * H, 50 * H].map(fmtSpan)).toEqual(["12m", "3h 30m", "2d 2h"]);
  });
});

describe("links", () => {
  it("join unnamed accounts of one provider and sign-in only", () => {
    const q = forecast([
      account("mac"),
      account("nuc"),
      account("named", { identity: "verified" }),
      account("other", { source: "claude-code" }),
    ]);
    expect(linkableHosts(q, q.accounts[0]!)).toEqual(["mac", "nuc"]);
  });

  it("take a host out of its old group and keep every other link", () => {
    const a = { provider: "anthropic", source: "pi" };
    const other = { provider: "google", source: "pi", hostIds: ["mac", "nuc"] };
    const links = [{ ...a, hostIds: ["away", "mac", "nuc"] }, other];
    expect(withLink(links, a, ["mac", "new"])).toEqual([
      { ...a, hostIds: ["away", "nuc"] },
      other,
      { ...a, hostIds: ["mac", "new"] },
    ]);
    expect(withoutLink(links, a, ["mac", "nuc"])).toEqual([other]);
  });
});

describe("QuotaWindows", () => {
  it("shows each account's limits, pace, reset and hosts", async () => {
    api.get.mockResolvedValue(
      forecast([account("mac", { hostIds: ["mac", "nuc"], identity: "verified" })]),
    );
    render(<QuotaWindows />);
    const row = await screen.findByTestId("quota-account");
    for (const text of ["anthropic", "Mac, NUC", "40% used", "20.0 points an hour", "Resets in 5h"])
      expect(row.textContent).toContain(text);
    expect(row.textContent).toContain("At this pace, runs out in 3h 00m");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("links hosts you say share an account, from the links it was shown", async () => {
    api.get.mockResolvedValue(forecast([account("mac"), account("nuc")]));
    const linked = account("mac", { hostIds: ["mac", "nuc"], identity: "linked" });
    const links = [{ provider: "anthropic", source: "pi", hostIds: ["mac", "nuc"] }];
    api.put.mockResolvedValueOnce(forecast([linked], { revision: "r2", links }));
    render(<QuotaWindows />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Link hosts" }))[0]!);
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save link" });
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "NUC" }));
    fireEvent.click(save);
    await screen.findByText(/linked by you/);
    expect(api.put).toHaveBeenCalledWith("/api/ledger/quotas/links", {
      revision: "r1",
      groups: links,
    });
    api.put.mockResolvedValueOnce(forecast([account("mac"), account("nuc")]));
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    await waitFor(() =>
      expect(api.put).toHaveBeenLastCalledWith("/api/ledger/quotas/links", {
        revision: "r2",
        groups: [],
      }),
    );
  });

  it("reads again when the links changed elsewhere", async () => {
    api.get.mockResolvedValue(forecast([account("mac"), account("nuc")]));
    api.put.mockRejectedValue(new ApiClientError("conflict", "The host links changed", 409));
    render(<QuotaWindows />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Link hosts" }))[0]!);
    fireEvent.click(screen.getByRole("checkbox", { name: "NUC" }));
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The host links changed");
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("says when there is nothing to show, and is gone for an older coordinator", async () => {
    api.get.mockResolvedValue(forecast([]));
    const { unmount } = render(<QuotaWindows />);
    await screen.findByText(/No recent subscription readings/);
    unmount();
    clearResourceCache();
    api.get.mockRejectedValue(new ApiClientError("not_found", "no route", 404));
    const { container } = render(<QuotaWindows />);
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
