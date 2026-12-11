// @vitest-environment happy-dom
import { type ConfigStatus, EMPTY_CONFIG_STATUS } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigErrorBanner } from "../src/app/AppShell";
import { lockedReason } from "../src/features/config/useConfigStatus";
import { ConfigurationSection } from "../src/features/settings/ConfigurationSection";
import { clearResourceCache } from "../src/lib/useResource";

export const status = (patch: Partial<ConfigStatus> = {}): ConfigStatus => ({
  ...EMPTY_CONFIG_STATUS,
  state: "ok",
  source: "/etc/pifi.yaml",
  ...patch,
  managed: { ...EMPTY_CONFIG_STATUS.managed, ...patch.managed },
});

describe("lockedReason", () => {
  it("is null when the configuration is off", () => {
    const s = status({
      state: "off",
      managed: { ...EMPTY_CONFIG_STATUS.managed, automations: ["a"] },
    });
    expect(lockedReason(s, "automation", "a")).toBeNull();
  });
  it("locks a whole thing", () => {
    const s = status({ managed: { ...EMPTY_CONFIG_STATUS.managed, automations: ["a"] } });
    expect(lockedReason(s, "automation", "a")).toBe("Set in pifi.yaml");
    expect(lockedReason(s, "automation", "b")).toBeNull();
    expect(lockedReason(s, "rule", "a")).toBeNull();
  });
  it("locks a field", () => {
    const s = status({
      managed: { ...EMPTY_CONFIG_STATUS.managed, projects: { p: ["delivery.base"] } },
    });
    expect(lockedReason(s, "project", "p", "delivery.base")).toBe("Set in pifi.yaml");
    expect(lockedReason(s, "project", "p", "setupCommand")).toBeNull();
    expect(lockedReason(s, "project", "p")).toBeNull();
    expect(lockedReason(s, "project", "other", "delivery.base")).toBeNull();
  });
  it("names the environment variable", () => {
    const s = status({
      managed: { ...EMPTY_CONFIG_STATUS.managed, settings: { automations: ["maxConcurrent"] } },
      env: { "automations.maxConcurrent": "PIFI_MAX" },
    });
    expect(lockedReason(s, "settings", "automations", "maxConcurrent")).toBe("Set by PIFI_MAX");
    expect(lockedReason(s, "settings", "automations", "other")).toBeNull();
    expect(lockedReason(s, "settings", "toString", "x")).toBeNull();
  });
});

let current: ConfigStatus;
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clearResourceCache();
  current = status();
  fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/config/reload" && init?.method === "POST")
      return Response.json(current);
    if (String(url) === "/api/config") return Response.json(current);
    return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Configuration page", () => {
  const page = () =>
    render(
      <MemoryRouter>
        <ConfigurationSection />
      </MemoryRouter>,
    );

  it("shows an ok state and reloads", async () => {
    current = status({
      hash: "abcdef0123456789",
      appliedAt: "2026-11-02T10:00:00.000Z",
      warnings: ["unused key"],
      restartNeeded: true,
      managed: { ...EMPTY_CONFIG_STATUS.managed, automations: ["a", "b"] },
    });
    page();
    await screen.findByText("OK");
    expect(screen.getByText("abcdef012345")).toBeTruthy();
    expect(screen.getByText("unused key")).toBeTruthy();
    expect(screen.getByText(/restart PiFi to apply them/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Reload/ }));
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([u, i]) => u === "/api/config/reload" && (i as RequestInit)?.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("shows an error as file:line: message", async () => {
    current = status({
      state: "error",
      error: { message: "bad key", file: "pifi.yaml", line: 4 },
    });
    page();
    await screen.findByText(/pifi\.yaml:4: bad key/);
  });

  it("explains how to turn it on when off", async () => {
    current = status({ state: "off", source: null });
    page();
    await screen.findByText(/PIFI_CONFIG/);
    expect(screen.queryByRole("button", { name: /Reload/ })).toBeNull();
  });
});

describe("ConfigErrorBanner", () => {
  const banner = () =>
    render(
      <MemoryRouter>
        <ConfigErrorBanner />
      </MemoryRouter>,
    );
  it("shows on error only", async () => {
    current = status({ state: "error", error: { message: "x" } });
    banner();
    await screen.findByText(/pifi\.yaml has an error/);
    cleanup();
    clearResourceCache();
    current = status();
    banner();
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(screen.queryByText(/pifi\.yaml has an error/)).toBeNull();
  });
});
