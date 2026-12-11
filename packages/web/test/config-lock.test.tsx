// @vitest-environment happy-dom
import {
  AutomationInput,
  type ConfigStatus,
  DELIVERY_CEILINGS,
  EMPTY_CONFIG_STATUS,
  Project,
  type Scope,
} from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigErrorBanner } from "../src/app/AppShell";
import AutomationView from "../src/features/automations/AutomationView";
import { draftToInput, emptyDraft, presetDraft } from "../src/features/automations/describe";
import { lockedReason } from "../src/features/config/useConfigStatus";
import { ConfigurationSection } from "../src/features/settings/ConfigurationSection";
import { ProjectDetail } from "../src/features/settings/ProjectDetail";
import { ScopesSection } from "../src/features/settings/ScopesSection";
import { clearResourceCache } from "../src/lib/useResource";
import { useSyncStore } from "../src/sync/store";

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
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

const now = "2026-11-02T10:00:00.000Z";
const managed = (m: Partial<ConfigStatus["managed"]>) => ({ ...EMPTY_CONFIG_STATUS.managed, ...m });

describe("locked automation editor", () => {
  const input = AutomationInput.parse(
    draftToInput({
      ...presetDraft("chore", emptyDraft({ projectId: "alpha", timezone: "UTC" })),
      name: "Weekly chore",
      title: "Tidy",
      targetScopeId: "s1",
    }),
  );
  const automation = {
    ...input,
    id: "a1",
    nextAt: null,
    lastEvaluatedAt: null,
    lastOutcome: null,
    failureCount: 0,
    webhookTokenSet: false,
    createdAt: now,
    updatedAt: now,
  };
  const mount = () => {
    const base = fetcher.getMockImplementation() as (
      u: string,
      i?: RequestInit,
    ) => Promise<Response>;
    fetcher.mockImplementation(async (u: string, i?: RequestInit) =>
      String(u) === "/api/automations/a1" ? Response.json(automation) : base(u, i),
    );
    return render(
      <MemoryRouter initialEntries={["/automations/a1"]}>
        <Routes>
          <Route path="/automations/:automationId" element={<AutomationView />} />
        </Routes>
      </MemoryRouter>,
    );
  };

  it("disables the form and Save for a managed automation but not Run now", async () => {
    current = status({ managed: managed({ automations: ["a1"] }) });
    mount();
    const form = await screen.findByRole("form", { name: "Weekly chore" });
    await screen.findByTestId("managed-note");
    const name = within(form).getAllByRole("textbox")[0] as HTMLInputElement;
    expect(name.closest("fieldset[disabled]")).not.toBeNull();
    for (const b of screen.getAllByRole("button", { name: /^Save$/ }))
      expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Delete automation" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getAllByRole("button", { name: "Run now" })[0] as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("leaves an unmanaged automation editable", async () => {
    current = status();
    mount();
    const form = await screen.findByRole("form", { name: "Weekly chore" });
    expect(within(form).getAllByRole("textbox")[0]?.closest("fieldset[disabled]")).toBeNull();
    expect(screen.queryByTestId("managed-note")).toBeNull();
  });
});

const alpha = Project.parse({
  id: "alpha",
  name: "alpha",
  repoIdentity: "https://github.com/acme/alpha",
  defaultProfileId: null,
  defaultHostId: null,
  maxConcurrentRuns: 1,
  automationEnabled: false,
  setupCommand: null,
  checks: [],
  workspaceSharing: "single_writer",
  createdAt: now,
  updatedAt: now,
});

describe("locked project fields", () => {
  it("disables only the managed delivery field", async () => {
    current = status({ managed: managed({ projects: { alpha: ["delivery.base"] } }) });
    useSyncStore.setState({ projects: { alpha }, hydrated: true });
    render(
      <MemoryRouter initialEntries={["/projects/alpha"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    const base = (await screen.findByLabelText(/Base branch/)) as HTMLInputElement;
    await waitFor(() => expect(base.disabled).toBe(true));
    expect((screen.getByLabelText(/Setup command/) as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText(/Branch name for issues/) as HTMLInputElement).disabled).toBe(
      false,
    );
    expect((screen.getByLabelText("Unattended work may") as HTMLSelectElement).disabled).toBe(
      false,
    );
  });
});

describe("locked scopes unattended select", () => {
  const scope: Scope = {
    id: "board",
    name: "Board",
    mode: "all",
    sessionIds: [],
    hostIds: null,
    projectIds: ["alpha"],
    createdAt: now,
    updatedAt: now,
    source: {
      kind: "github",
      hostId: "h",
      owner: "acme",
      repositories: null,
      board: null,
      enabled: true,
      login: "me",
      lastSyncedAt: now,
      lastError: null,
      writeBack: false,
      moveShared: false,
    },
  };
  it("disables the select for a project whose delivery.ceiling is managed", async () => {
    current = status({ managed: managed({ projects: { alpha: ["delivery.ceiling"] } }) });
    useSyncStore.setState({ projects: { alpha }, scopes: { board: scope }, hydrated: true });
    render(
      <MemoryRouter>
        <ScopesSection />
      </MemoryRouter>,
    );
    const select = (await screen.findByLabelText("Unattended work in alpha")) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(true));
    expect(DELIVERY_CEILINGS).toContain(select.value);
  });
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
