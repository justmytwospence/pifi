import type { Checkout, Host, Project, Workspace } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  launchFromSearch,
  launchPath,
  projectIndex,
  worktreeDetail,
} from "../src/features/projects/model";
import { type EntityState, emptyEntities } from "../src/sync/reduce";
import { session } from "./fixtures";

const T = (day: number) => `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`;

const byId = <V extends { id: string }>(...values: V[]) =>
  Object.fromEntries(values.map((v) => [v.id, v]));

const host = (id: string, name: string, patch: Partial<Host> = {}) =>
  ({ id, name, connectivity: "connected", revokedAt: null, ...patch }) as Host;
const project = (id: string, patch: Partial<Project> = {}) =>
  ({ id, name: id, repoIdentity: `https://github.com/acme/${id}`, ...patch }) as Project;
const checkout = (id: string, projectId: string, hostId: string) =>
  ({ id, projectId, hostId, path: `/src/${id}`, createdAt: T(1) }) as Checkout;
const workspace = (id: string, c: Checkout, patch: Partial<Workspace> = {}) =>
  ({
    id,
    checkoutId: c.id,
    projectId: c.projectId,
    hostId: c.hostId,
    path: `/src/${id}`,
    branch: "main",
    provenance: "discovered",
    git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
    archivedAt: null,
    updatedAt: T(1),
    ...patch,
  }) as Workspace;

const mac = host("h_mac", "Mac");
const nuc = host("h_nuc", "nuc", { connectivity: "disconnected" });
const onMac = checkout("c_mac", "app", mac.id);
const second = checkout("c_two", "app", mac.id);
const onNuc = checkout("c_nuc", "app", nuc.id);

function state(patch: Partial<EntityState> = {}): EntityState {
  return {
    ...emptyEntities(),
    hosts: byId(mac, nuc),
    projects: byId(project("app")),
    checkouts: byId(onMac, second, onNuc),
    workspaces: byId(
      workspace("w_main", onMac, { provenance: "main" }),
      workspace("w_old", onMac, { branch: "old" }),
      workspace("w_fix", onMac, { branch: "fix" }),
      workspace("w_nuc", onNuc, { branch: "fix" }),
      workspace("w_two", second, { branch: null }),
      workspace("w_gone", onMac, { branch: "gone", archivedAt: T(2) }),
    ),
    sessions: byId(
      session("s_fix", { workspaceId: "w_fix", hostId: mac.id, lastActivityAt: T(5) }),
      session("s_extra", { workspaceId: "w_fix", hostId: mac.id, lastActivityAt: T(4) }),
      session("s_nuc", { workspaceId: "w_nuc", hostId: nuc.id, lastActivityAt: T(9) }),
      session("s_child", {
        workspaceId: "w_fix",
        provenance: "subagent",
        parentSessionId: "s_fix",
      }),
      session("s_arch", { workspaceId: "w_old", archivedAt: T(3) }),
    ),
    ...patch,
  };
}

describe("projectIndex", () => {
  it("keeps hosts and checkouts apart, main first, then by activity", () => {
    const [row] = projectIndex(state(), null, "");
    expect(row!.locations.map((l) => [l.host.id, l.checkout?.id])).toEqual([
      [mac.id, "c_mac"],
      [mac.id, "c_two"],
      [nuc.id, "c_nuc"],
    ]);
    expect(row!.locations[0]!.worktrees.map((w) => w.workspace.id)).toEqual([
      "w_main",
      "w_fix",
      "w_old",
    ]);
    const fix = row!.locations[0]!.worktrees[1]!;
    expect(fix.primary!.lastActivityAt).toBeDefined();
    expect([fix.primary!.id, ...fix.others.map((s) => s.id)].sort()).toEqual(["s_extra", "s_fix"]);
    expect(fix.branch!.subagents.map((s) => s.id)).toEqual(["s_child"]);
    // The same branch name on the other machine is its own launch target.
    expect(row!.locations[2]!.worktrees[0]!.primary!.id).toBe("s_nuc");
  });

  it("shows empty and detached worktrees, without placeholder or archived sessions", () => {
    const [row] = projectIndex(state(), null, "");
    const [, , old] = row!.locations[0]!.worktrees;
    expect(old).toMatchObject({ primary: null, others: [] });
    expect(row!.locations[1]!.worktrees[0]!.workspace.branch).toBeNull();
    expect(row!.locations[1]!.worktrees[0]!.primary).toBeNull();
  });

  it("filters by host and query", () => {
    expect(projectIndex(state(), nuc.id, "")[0]!.locations.map((l) => l.host.id)).toEqual([nuc.id]);
    expect(projectIndex(state(), "h_none", "")).toEqual([]);
    const found = projectIndex(state(), null, "session s_nuc");
    expect(found[0]!.locations.map((l) => l.checkout?.id)).toEqual(["c_nuc"]);
    expect(projectIndex(state(), null, "acme/app")[0]!.locations).toHaveLength(3);
    expect(projectIndex(state(), null, "nothing")).toEqual([]);
  });

  it("offers a host without a checkout only for listed repositories", () => {
    const listed = state({
      projects: byId(project("app", { catalog: { state: "listed" } })),
      checkouts: byId(onMac),
      workspaces: {},
      sessions: {},
    });
    expect(projectIndex(listed, null, "")[0]!.locations.map((l) => l.checkout?.id ?? null)).toEqual(
      ["c_mac", null],
    );
    const legacy = { ...listed, projects: byId(project("app")) };
    expect(projectIndex(legacy, null, "")[0]!.locations).toHaveLength(1);
    const delisted = state({
      projects: byId(project("app", { catalog: { state: "delisted" } })),
      checkouts: {},
      workspaces: {},
      sessions: {},
    });
    expect(projectIndex(delisted, null, "")).toEqual([]);
  });
});

describe("worktreeDetail", () => {
  it("finds one worktree and refuses archived, missing or foreign ones", () => {
    expect(worktreeDetail(state(), "app", "w_fix")!.primary!.id).toBe("s_fix");
    expect(worktreeDetail(state(), "app", "w_gone")).toBeNull();
    expect(worktreeDetail(state(), "app", "nope")).toBeNull();
    expect(worktreeDetail(state(), "other", "w_fix")).toBeNull();
  });
});

describe("launch URLs", () => {
  it("round-trips a location and ignores other queries", () => {
    const request = { projectId: "a/b", hostId: "h", workspaceId: "w" };
    const path = launchPath(request);
    expect(path.startsWith("/code?launch=new&")).toBe(true);
    expect(launchFromSearch(path.slice(path.indexOf("?")))).toEqual(request);
    expect(launchFromSearch("?tab=changes")).toBeNull();
  });
});
