// @vitest-environment happy-dom
import type { Checkout, Host, Project, Workspace } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeApi } from "../src/features/code/api";
import { launchPrecondition, NewSessionFlow } from "../src/features/code/NewSession";
import ProjectsView from "../src/features/projects";
import { useSyncStore } from "../src/sync/store";

const project = {
  id: "app",
  name: "app",
  repoIdentity: "https://github.com/acme/app",
  defaultHostId: null,
  defaultProfileId: null,
} as Project;
const host = (id: string, name: string, patch: Partial<Host> = {}) =>
  ({
    id,
    name,
    connectivity: "connected",
    revokedAt: null,
    piCompatible: true,
    capabilities: { terminal: true },
    ...patch,
  }) as unknown as Host;
const checkout = (id: string, hostId: string) =>
  ({
    id,
    projectId: "app",
    hostId,
    path: `/src/${id}`,
    defaultBranch: "main",
    createdAt: "",
  }) as Checkout;
const workspace = (id: string, c: Checkout, patch: Partial<Workspace> = {}) =>
  ({
    id,
    checkoutId: c.id,
    projectId: "app",
    hostId: c.hostId,
    path: `/src/${id}`,
    branch: id,
    provenance: "discovered",
    git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: "2026-11-01T10:00:00.000Z",
    ...patch,
  }) as Workspace;

const mac = checkout("c_mac", "mac");
const nuc = checkout("c_nuc", "nuc");
const catalog = () => ({
  projects: { app: project },
  hosts: { mac: host("mac", "Mac"), nuc: host("nuc", "NUC", { connectivity: "disconnected" }) },
  checkouts: { c_mac: mac, c_nuc: nuc },
  workspaces: {
    main: workspace("main", mac, { provenance: "main" }),
    feature: workspace("feature", mac),
    remote: workspace("remote", nuc),
  },
  sessions: {},
});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([])),
  );
  useSyncStore.setState({ ...catalog(), hydrated: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("launchPrecondition", () => {
  const input = {
    projectId: "app",
    hostId: "mac",
    checkoutId: "c_mac",
    workspaceId: "feature" as string | null,
    branch: null,
  };
  const check = (patch: Partial<typeof input>, hosts = catalog().hosts) =>
    launchPrecondition({ ...catalog(), hosts }, { ...input, ...patch });

  it("passes a connected terminal host and names one recovery otherwise", () => {
    expect(check({})).toBeNull();
    expect(check({ hostId: "nuc", workspaceId: "remote" })?.recovery).toBe("connect");
    expect(
      check({}, { ...catalog().hosts, mac: host("mac", "Mac", { capabilities: null }) }),
    ).toEqual(expect.objectContaining({ recovery: "update" }));
    expect(
      check(
        {},
        {
          ...catalog().hosts,
          mac: host("mac", "Mac", { capabilities: { terminal: false } as Host["capabilities"] }),
        },
      )?.recovery,
    ).toBe("terminal");
    expect(check({ workspaceId: null, checkoutId: "c_nuc" })?.recovery).toBe("prepare");
  });

  it("refuses a worktree from another host and a bad branch", () => {
    expect(check({ workspaceId: "remote" })?.message).toMatch("Worktree no longer available");
    expect(
      launchPrecondition(catalog(), { ...input, workspaceId: null, branch: "a b" })?.message,
    ).toMatch("spaces");
  });
});

describe("NewSessionFlow with a location", () => {
  const flow = (props: { hostId?: string; workspaceId?: string }) =>
    render(
      <MemoryRouter>
        <NewSessionFlow
          open
          mobile={false}
          projectId="app"
          onClose={() => {}}
          onCreated={() => {}}
          {...props}
        />
      </MemoryRouter>,
    );

  it("starts on the asked worktree and keeps the message", () => {
    const view = flow({ hostId: "mac", workspaceId: "feature" });
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe("feature");
    fireEvent.change(screen.getByLabelText(/What should Pi do/), { target: { value: "later" } });
    view.unmount();
    flow({ hostId: "mac" });
    expect((screen.getByLabelText(/What should Pi do/) as HTMLTextAreaElement).value).toBe("later");
  });

  it("keeps the launch identity on a lost reply, but not on a different prompt", async () => {
    const start = vi.spyOn(codeApi, "createSession").mockRejectedValue(new Error("Disconnected"));
    flow({ hostId: "mac", workspaceId: "feature" });
    const send = async (n: number) => {
      fireEvent.click(screen.getByRole("button", { name: "Start session" }));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(n));
      await screen.findByText("Disconnected");
      return start.mock.calls[n - 1]![0].requestId;
    };
    const first = await send(1);
    expect(first).toMatch(/^ses_/);
    expect(await send(2)).toBe(first);
    fireEvent.change(screen.getByLabelText(/What should Pi do/), { target: { value: "new task" } });
    expect(await send(3)).not.toBe(first);
  });

  it("does not move off an offline host or a removed worktree", () => {
    flow({ workspaceId: "remote" });
    expect((screen.getByLabelText("Host") as HTMLSelectElement).value).toBe("nuc");
    expect(screen.getByRole("status").textContent).toContain("NUC is offline");
    cleanup();
    flow({ hostId: "mac", workspaceId: "deleted" });
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe("deleted");
    expect(screen.getByRole("status").textContent).toContain("Worktree no longer available");
  });
});

describe("ProjectsView", () => {
  const view = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects" element={<ProjectsView />} />
          <Route path="/projects/:projectId" element={<ProjectsView />} />
          <Route path="/projects/:projectId/worktrees/:workspaceId" element={<ProjectsView />} />
        </Routes>
      </MemoryRouter>,
    );

  it("delegates to the list, project and worktree views", () => {
    view("/projects");
    expect(screen.getByRole("link", { name: /app/ }).getAttribute("href")).toBe("/projects/app");
    cleanup();
    view("/projects/app");
    expect(screen.getByRole("link", { name: "feature" }).getAttribute("href")).toBe(
      "/projects/app/worktrees/feature",
    );
    cleanup();
    view("/projects/app/worktrees/feature");
    expect(screen.getByRole("button", { name: "New session here" })).toBeTruthy();
    cleanup();
    view("/projects/app/worktrees/deleted");
    expect(screen.getByText("Worktree no longer available")).toBeTruthy();
  });
});
