// @vitest-environment happy-dom
import { Project, type Scope, type Workspace } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  followLabel,
  landedRuleOf,
  landedRulePatch,
  landedSwitchPatch,
  removesLanded,
} from "../src/features/settings/landedWorktrees";
import { ProjectDetail } from "../src/features/settings/ProjectDetail";
import { ScopesSection } from "../src/features/settings/ScopesSection";
import { gitSummary, WorkspacesCard } from "../src/features/settings/WorkspacesCard";
import type { BoardCard } from "../src/features/workboard/model";
import { mergedLabel } from "../src/features/workboard/model";
import { clearResourceCache } from "../src/lib/useResource";
import { useSyncStore } from "../src/sync/store";

const now = "2026-12-17T10:00:00.000Z";
const project = (over: Partial<Project> = {}) =>
  Project.parse({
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
    ...over,
  });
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
    hostId: "source-host",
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

let everywhere = true;
const fetcher = vi.fn<typeof fetch>();
const patches = () =>
  fetcher.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }));

beforeEach(() => {
  everywhere = true;
  clearResourceCache();
  fetcher.mockReset();
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "PATCH") return Response.json({});
    if (String(url) === "/api/scopes") return Response.json([]);
    if (String(url) === "/api/settings/sessions") {
      return Response.json({
        archiveEndedAfterDays: 3,
        keepUnreadDays: 7,
        archiveWhenClosed: true,
        removeLandedWorktrees: everywhere,
        sleepIdleAfterMinutes: 0,
      });
    }
    return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  cleanup();
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

describe("landed worktree rules", () => {
  it("map the two project fields to one rule and back", () => {
    expect(landedRuleOf({ removeLanded: false })).toBe("follow");
    expect(landedRuleOf({ removeLanded: true, keepLanded: false })).toBe("remove");
    expect(landedRuleOf({ removeLanded: true, keepLanded: true })).toBe("keep");
    expect(landedRulePatch("follow")).toEqual({ removeLanded: false, keepLanded: false });
    expect(landedRulePatch("remove")).toEqual({ removeLanded: true, keepLanded: false });
    expect(landedRulePatch("keep")).toEqual({ removeLanded: false, keepLanded: true });
  });

  it("the switch shows and sets the effective state", () => {
    expect(removesLanded({ removeLanded: false }, true)).toBe(true);
    expect(removesLanded({ removeLanded: false }, false)).toBe(false);
    expect(removesLanded({ removeLanded: false, keepLanded: true }, true)).toBe(false);
    expect(landedSwitchPatch(false, true)).toEqual({ removeLanded: false, keepLanded: true });
    expect(landedSwitchPatch(false, false)).toEqual({ removeLanded: false, keepLanded: false });
    expect(landedSwitchPatch(true, true)).toEqual({ removeLanded: true, keepLanded: false });
    expect(followLabel(undefined)).toBe("Follow the setting for every project");
  });
});

describe("Settings › project: Landed worktrees", () => {
  const mount = () =>
    render(
      <MemoryRouter initialEntries={["/projects/alpha"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectDetail />} />
        </Routes>
      </MemoryRouter>,
    );

  it("offers the three rules and saves the one chosen", async () => {
    useSyncStore.setState({ projects: { alpha: project() }, hydrated: true });
    mount();
    const select = (await screen.findByLabelText("Landed worktrees")) as HTMLSelectElement;
    await waitFor(() =>
      expect([...select.options].map((o) => o.textContent)).toEqual([
        "Follow the setting for every project (now on)",
        "Always remove",
        "Never remove",
      ]),
    );
    expect(select.value).toBe("follow");
    fireEvent.change(select, { target: { value: "keep" } });
    fireEvent.click(within(select.closest("form")!).getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]!.body).toMatchObject({ removeLanded: false, keepLanded: true });
  });

  it("shows the setting for every project when it is off, and an older project's rule", async () => {
    everywhere = false;
    useSyncStore.setState({
      projects: { alpha: project({ removeLanded: true }) },
      hydrated: true,
    });
    mount();
    const select = (await screen.findByLabelText("Landed worktrees")) as HTMLSelectElement;
    await waitFor(() =>
      expect(select.options[0]!.textContent).toBe("Follow the setting for every project (now off)"),
    );
    expect(select.value).toBe("remove");
  });
});

describe("Settings › scopes: the removal switch", () => {
  const mount = () =>
    render(
      <MemoryRouter>
        <ScopesSection />
      </MemoryRouter>,
    );
  const toggle = async () => {
    const s = await screen.findByRole("switch", { name: "Remove landed worktrees of alpha" });
    await waitFor(() => expect(s.hasAttribute("disabled")).toBe(false));
    return s;
  };

  it("is on for a project that follows the setting while it is on; off keeps its worktrees", async () => {
    useSyncStore.setState({
      projects: { alpha: project() },
      scopes: { board: scope },
      hydrated: true,
    });
    mount();
    const s = await toggle();
    expect(s.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(s);
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toEqual({
      url: "/api/projects/alpha",
      body: { removeLanded: false, keepLanded: true },
    });
  });

  it("turning it on removes always", async () => {
    useSyncStore.setState({
      projects: { alpha: project({ keepLanded: true }) },
      scopes: { board: scope },
      hydrated: true,
    });
    mount();
    const s = await toggle();
    expect(s.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(s);
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]!.body).toEqual({ removeLanded: true, keepLanded: false });
  });
});

describe("Settings › project: workspaces", () => {
  const ws = (over: Partial<Workspace> = {}): Workspace => ({
    id: "w1",
    checkoutId: "c1",
    projectId: "alpha",
    hostId: "h1",
    path: "/repo/.worktrees/feat",
    branch: "feat",
    baseBranch: null,
    provenance: "managed",
    git: { dirty: false, changedFiles: 0, ahead: 1, behind: 0, unmerged: true },
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: now,
    ...over,
  });

  it("shows why a landed worktree is kept", () => {
    useSyncStore.setState({
      workspaces: { w1: ws({ landedNote: "Landed; kept: in use (vim (pid 5))" }) },
      hydrated: true,
    });
    render(<WorkspacesCard project={project()} />);
    expect(screen.getByTestId("landed-note").textContent).toBe(
      "Landed; kept: in use (vim (pid 5))",
    );
  });

  it("no note without one", () => {
    useSyncStore.setState({ workspaces: { w1: ws() }, hydrated: true });
    render(<WorkspacesCard project={project()} />);
    expect(screen.queryByTestId("landed-note")).toBeNull();
  });

  it("says Landed without a pull request and Merged with one", () => {
    const git = { dirty: false, changedFiles: 0, ahead: 1, behind: 0, unmerged: true };
    expect(gitSummary(ws({ git: { ...git, landed: true } }))).toBe(
      "Clean · 1 ahead, 0 behind · Landed",
    );
    expect(
      gitSummary(
        ws({
          git,
          github: {
            status: "ready",
            pullRequest: { state: "MERGED" },
          } as unknown as Workspace["github"],
        }),
      ),
    ).toBe("Clean · 1 ahead, 0 behind · Merged");
    expect(gitSummary(ws({ git }))).toBe("Clean · 1 ahead, 0 behind · Not merged into base");
  });
});

describe("Board: the merged column", () => {
  const card = (state: "MERGED" | null): BoardCard =>
    ({
      key: `b:${state}`,
      branch: { pullRequest: state ? { number: 1, url: "u", state } : null },
    }) as unknown as BoardCard;

  it("reads Landed when no card has a merged pull request", () => {
    expect(mergedLabel([card(null)])).toBe("Landed");
    expect(mergedLabel([card(null), card("MERGED")])).toBe("Merged");
    expect(mergedLabel([])).toBe("Merged");
  });
});
