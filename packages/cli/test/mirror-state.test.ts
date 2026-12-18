import type { Checkout, Host, Project, Scope, Workspace } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  followedFrom,
  followedSessions,
  type MirrorState,
  mirroredSessions,
  paneSession,
  scopedSessions,
  spaceLabel,
  wantedSessions,
} from "../src/mirror/state.js";
import { session } from "./herdr-fixtures.js";

const NOW = Date.parse("2026-11-03T00:00:00Z");

function workspace(id: string, over: Partial<Workspace> = {}): Workspace {
  return {
    id,
    checkoutId: "chk_mac",
    projectId: "prj_sy",
    hostId: "hst_mac",
    path: "/repo",
    branch: "main",
    baseBranch: null,
    provenance: "main",
    git: {} as Workspace["git"],
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: "2026-11-02T00:00:00Z",
    ...over,
  };
}

function state(over: Partial<MirrorState> = {}): MirrorState {
  return {
    sessions: [],
    workspaces: [
      workspace("wsp_main"),
      workspace("wsp_feat", {
        path: "/repo/.worktrees/feat",
        branch: "feat",
        provenance: "managed",
      }),
      workspace("wsp_other", { projectId: "prj_29", path: "/29ers", checkoutId: "chk_29" }),
    ],
    projects: [
      { id: "prj_sy", name: "pifi" },
      { id: "prj_29", name: "29ers" },
    ] as Project[],
    hosts: [
      { id: "hst_mac", name: "mac", capabilities: { terminal: true } },
      { id: "hst_nuc", name: "nuc", capabilities: { terminal: true } },
    ] as Host[],
    checkouts: [
      { id: "chk_mac", projectId: "prj_sy", hostId: "hst_mac" },
      { id: "chk_29", projectId: "prj_29", hostId: "hst_mac" },
    ] as Checkout[],
    scopes: [],
    ...over,
  };
}

describe("what a client can show", () => {
  it("mirrors only sessions with a Pi terminal, now or when resumed", () => {
    const st = state({
      hosts: [
        { id: "hst_mac", name: "mac", capabilities: { terminal: true } },
        { id: "hst_nuc", name: "nuc", capabilities: { terminal: false } },
      ] as Host[],
      sessions: [
        session("ses_1", { hostId: "hst_nuc", workspaceId: "wsp_other", projectId: "prj_29" }),
        session("ses_2", { terminal: false, workspaceId: "wsp_other", projectId: "prj_29" }),
        session("ses_3", { runtime: "stopped", terminal: undefined, workspaceId: "wsp_feat" }),
        session("ses_4", { runtime: "starting", terminal: undefined }),
      ],
    });
    expect(mirroredSessions(st).map((s) => s.id)).toEqual(["ses_3", "ses_4"]);
  });

  it("labels spaces by project, adding the host only for projects on several hosts", () => {
    const st = state();
    expect(spaceLabel("wsp_main", st)).toBe("pifi");
    const two = state({
      checkouts: [
        { id: "chk_mac", projectId: "prj_sy", hostId: "hst_mac" },
        { id: "chk_nuc", projectId: "prj_sy", hostId: "hst_nuc" },
      ] as Checkout[],
    });
    expect(spaceLabel("wsp_feat", two)).toBe("pifi · feat · mac");
  });

  it("a GitHub scope mirrors issue sessions and live ones only", () => {
    const scope = {
      id: "viw_t",
      name: "personal",
      mode: "all",
      projectIds: ["prj_sy"],
      hostIds: null,
      sessionIds: [],
      source: { kind: "github" },
      createdAt: "",
      updatedAt: "",
    } as const;
    const st = state({
      sessions: [
        session("ses_live"),
        session("ses_old", { runtime: "stopped" }),
        session("ses_issue", {
          runtime: "stopped",
          workspaceId: "wsp_feat",
          cwd: "/repo/.worktrees/feat",
        }),
      ],
      issues: [
        {
          id: "trk_1:I_1",
          scopeId: "viw_t",
          itemId: "I_1",
          projectId: "prj_sy",
          repository: "me/pifi",
          number: 1,
          title: "x",
          url: "https://github.com/me/pifi/issues/1",
          assignees: [],
          branches: ["feat"],
          branch: null,
          workspaceId: null,
          pullRequest: null,
          board: null,
          updatedAt: "",
        },
      ],
    });
    expect(
      scopedSessions(st, scope as any)
        .map((s) => s.id)
        .sort(),
    ).toEqual(["ses_issue", "ses_live"]);
  });
});

describe("one tab per active branch", () => {
  const DAY = 24 * 60 * 60_000;
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const feat = { workspaceId: "wsp_feat", cwd: "/repo/.worktrees/feat" };

  it("opens only each branch's primary, and only while the branch is active", () => {
    const st = state({
      sessions: [
        session("ses_1", { runtime: "stopped", lastActivityAt: ago(DAY) }),
        session("ses_2", { runtime: "stopped", lastActivityAt: ago(DAY / 2) }),
        session("ses_3", { ...feat, runtime: "stopped", lastActivityAt: ago(3 * DAY) }),
      ],
    });
    // ses_2 is wsp_main's primary (most recently active); feat stopped three days ago.
    expect(wantedSessions(st, null, NOW).map((s) => s.id)).toEqual(["ses_2"]);
    const unread = state({
      sessions: [session("ses_3", { ...st.sessions[2]!, unreadSince: ago(3 * DAY) })],
    });
    expect(wantedSessions(unread, null, NOW).map((s) => s.id)).toEqual(["ses_3"]);
    const live = state({ sessions: [session("ses_3", { ...st.sessions[2]!, runtime: "idle" })] });
    expect(wantedSessions(live, null, NOW).map((s) => s.id)).toEqual(["ses_3"]);
  });

  it("treats a pin as membership: a pinned extra stands for its branch only when the primary is not in the scope", () => {
    const old = { runtime: "stopped" as const, lastActivityAt: "2026-10-01T00:00:00Z" };
    const st = state({ sessions: [session("ses_1"), session("ses_2")] });
    const scope = {
      id: "viw_1",
      name: "v",
      mode: "pinned",
      projectIds: null,
      hostIds: null,
      sessionIds: ["ses_2"],
      source: null,
      createdAt: "",
      updatedAt: "",
    } as unknown as Scope;
    expect(wantedSessions(st, scope, NOW).map((s) => s.id)).toEqual(["ses_2"]);
    expect(wantedSessions(st, null, NOW).map((s) => s.id)).toEqual(["ses_1"]);
    // A pin is not activity: a long-stopped pinned session opens no tab.
    const stale = state({ sessions: [session("ses_1", old), session("ses_2", old)] });
    expect(wantedSessions(stale, scope, NOW)).toEqual([]);
  });

  it("opens no tab for a session whose Pi last ran by hand in this terminal", () => {
    const place = { terminalId: "herdr:a@m", pane: "w1:p2" };
    const st = state({ sessions: [session("ses_1", { runtime: "stopped", place })] });
    expect(wantedSessions(st, null, NOW, "herdr:a@m")).toEqual([]);
    expect(wantedSessions(st, null, NOW, "herdr:b@m").map((s) => s.id)).toEqual(["ses_1"]);
    // An older host reports only `external` while it runs.
    const old = state({
      sessions: [session("ses_1", { runtime: "stopped", external: { client: "herdr:a@m" } })],
    });
    expect(wantedSessions(old, null, NOW, "herdr:a@m")).toEqual([]);
  });

  it("finds the hand-started Pi in a focused pane", () => {
    const place = { terminalId: "herdr:a@m", pane: "w1:p2" };
    const external = { client: "herdr:a@m" };
    const st = state({ sessions: [session("ses_1", { terminal: false, external, place })] });
    expect(paneSession(st, "herdr:a@m", "w1:p2")).toBe("ses_1");
    expect(paneSession(st, "herdr:a@m", "w1:p3")).toBeNull();
    const stopped = state({ sessions: [session("ses_1", { runtime: "stopped", place })] });
    expect(paneSession(stopped, "herdr:a@m", "w1:p2")).toBeNull();
  });
});

describe("sessions started from this client's panes", () => {
  const CLIENT = "herdr:a@m";
  const parent = () => session("ses_1", { place: { terminalId: CLIENT, pane: "w1:p1" } });
  const child = (id: string, by: string, over = {}) =>
    session(id, {
      workspaceId: "wsp_feat",
      startedBy: { kind: "session", sessionId: by },
      ...over,
    });

  it("follows children and grandchildren, not the pane's own session or strangers", () => {
    const st = state({
      sessions: [parent(), child("ses_2", "ses_1"), child("ses_3", "ses_2"), session("ses_4")],
    });
    expect([...followedSessions(st, CLIENT)].sort()).toEqual(["ses_2", "ses_3"]);
    expect(followedSessions(st, "herdr:b@m").size).toBe(0);
    expect(followedSessions(st, null).size).toBe(0);
    const loop = state({
      sessions: [child("ses_2", "ses_3"), child("ses_3", "ses_2")],
    });
    expect(followedSessions(loop, CLIENT).size).toBe(0);
  });

  it("wants them whatever the client mirrors", () => {
    const st = state({ sessions: [parent(), child("ses_2", "ses_1")] });
    expect(wantedSessions(st, "off", NOW, CLIENT).map((s) => s.id)).toEqual(["ses_2"]);
    expect(wantedSessions(st, "off", NOW, "herdr:b@m")).toEqual([]);
    const scope = {
      id: "scp_x",
      mode: "pinned",
      projectIds: [],
      hostIds: null,
      sessionIds: [],
    } as unknown as Scope;
    expect(wantedSessions(st, scope, NOW, CLIENT).map((s) => s.id)).toEqual(["ses_2"]);
  });

  it("follows from the sessions a client shows, through grandchildren", () => {
    const st = state({
      sessions: [
        session("ses_1"),
        child("ses_2", "ses_1"),
        child("ses_3", "ses_2"),
        session("ses_4"),
      ],
    });
    expect([...followedFrom(st, new Set(["ses_1"]))].sort()).toEqual(["ses_2", "ses_3"]);
    expect([...followedFrom(st, new Set(["ses_2"]))]).toEqual(["ses_3"]);
    expect(followedFrom(st, new Set()).size).toBe(0);
  });
});
