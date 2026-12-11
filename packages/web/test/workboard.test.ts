import type {
  GitHubScope,
  GitHubSource,
  Host,
  Project,
  Scope,
  Session,
  TrackedIssue,
  Workspace,
} from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  type BoardCard,
  type BoardInput,
  boardMode,
  buildBoard,
  buildBoardWithEmpty,
  bulkTargets,
  canDrop,
  githubBoardOf,
  overlapChipOf,
  STARTED_LIMIT,
  STARTED_NEEDS_YOU,
} from "../src/features/workboard/model";
import { staleSources } from "../src/features/workboard/useWorkBoard";
import { attention, session } from "./fixtures";

const T0 = "2026-11-01T10:00:00.000Z";

const project = (id: string): Project =>
  ({ id, name: `Project ${id}`, repoIdentity: `https://github.com/acme/${id}` }) as Project;
const host = (id: string): Host => ({ id, name: `Host ${id}` }) as Host;

function ws(id: string, patch: Partial<Workspace> = {}): Workspace {
  return {
    id,
    checkoutId: "chk_1",
    projectId: "prj_1",
    hostId: "hst_1",
    path: `/repo/.worktrees/${id}`,
    branch: `feat/${id}`,
    baseBranch: "main",
    provenance: "managed",
    git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
    setup: { state: "none", log: "" },
    archivedAt: null,
    updatedAt: T0,
    ...patch,
  };
}

const board = (status: string | null) => ({
  projectId: "P",
  projectItemId: "PI",
  fieldId: "F",
  status,
  statusOptionId: status ? `o-${status}` : null,
  options: [
    { id: "o-Todo", name: "Todo" },
    { id: "o-Doing", name: "Doing" },
  ],
});

function issue(id: string, patch: Partial<TrackedIssue> = {}): TrackedIssue {
  return {
    id,
    scopeId: "trk_1",
    itemId: id,
    projectId: "prj_1",
    repository: "acme/prj_1",
    number: 7,
    title: `Issue ${id}`,
    url: "https://github.com/acme/prj_1/issues/7",
    assignees: [],
    branches: [],
    branch: null,
    workspaceId: null,
    pullRequest: null,
    board: null,
    updatedAt: T0,
    ...patch,
  };
}

const pr = (state: "OPEN" | "MERGED") => ({
  number: 3,
  state,
  url: "https://github.com/acme/prj_1/pull/3",
  headRefName: "x",
});

function input(patch: Partial<BoardInput> = {}): BoardInput {
  return {
    projects: { prj_1: project("prj_1"), prj_2: project("prj_2") },
    workspaces: {
      wm: ws("wm", { provenance: "main", branch: "main" }),
      w1: ws("w1"),
      w2: ws("w2"),
      w3: ws("w3"),
    },
    sessions: {
      a: session("a", { workspaceId: "w1", runtime: "running" }),
    } as Record<string, Session>,
    hosts: { hst_1: host("hst_1") },
    attention: {},
    interactions: {},
    issues: {
      i0: issue("i0"),
      i2: issue("i2", { workspaceId: "w2", pullRequest: pr("OPEN") }),
      i3: issue("i3", { workspaceId: "w3", pullRequest: pr("MERGED") }),
    },
    ...patch,
  };
}

const scope = (over: Partial<Scope> = {}): Scope =>
  ({
    id: "viw_1",
    name: "v",
    mode: "all",
    projectIds: null,
    hostIds: null,
    sessionIds: [],
    source: null,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  }) as Scope;

/** A GitHub scope with the id its issues carry. */
const github = (over: Partial<GitHubSource> = {}): GitHubScope =>
  scope({
    id: "trk_1",
    name: "personal",
    source: {
      kind: "github",
      owner: "acme",
      board: { projectNumber: 4, statusField: "Status", onStart: null, onReview: null },
      writeBack: true,
      ...over,
    } as GitHubSource,
  }) as GitHubScope;

const keys = (cols: ReturnType<typeof buildBoard>) =>
  Object.fromEntries(cols.map((c) => [c.id, c.cards.map((x) => x.key)]));

describe("work board", () => {
  it("leaves out worktrees with no session, issue or pull request when asked", () => {
    const data = input({ workspaces: { ...input().workspaces, w9: ws("w9") } });
    const opts = { scope: null, query: "", mode: "stage" as const, github: null };
    const shown = buildBoardWithEmpty(data, opts);
    expect(shown.empty).toBe(1);
    expect(shown.columns.flatMap((c) => c.cards).some((c) => c.key.endsWith("feat/w9"))).toBe(true);
    const hidden = buildBoardWithEmpty(data, { ...opts, showEmpty: false });
    expect(hidden.empty).toBe(1);
    const cards = hidden.columns.flatMap((c) => c.cards);
    expect(cards.some((c) => c.key.endsWith("feat/w9"))).toBe(false);
    // Worktrees with a session, an issue or a pull request stay.
    expect(cards.length).toBe(shown.columns.flatMap((c) => c.cards).length - 1);
  });

  it("puts branches and issues in stage columns from facts", () => {
    const cols = buildBoard(input(), { scope: null, query: "", mode: "stage", github: null });
    expect(cols.map((c) => c.label)).toEqual(["Not started", "Working", "In review", "Merged"]);
    expect(keys(cols)).toEqual({
      not_started: ["i:i0"],
      working: ["b:prj_1:feat/w1"],
      in_review: ["b:prj_1:feat/w2"],
      merged: ["b:prj_1:feat/w3"],
    });
    expect(cols[2]!.cards[0]).toMatchObject({ key: "b:prj_1:feat/w2", sessionId: null });
    const w1 = cols[1]!.cards[0]!;
    expect(w1).toMatchObject({ sessionId: "a", branchLabel: "feat/w1", host: null });
  });

  it("marks the cards of branches that change the same files", () => {
    const opts = { scope: null, query: "", mode: "stage" as const, github: null };
    const overlaps = [
      {
        id: "w1|w2",
        projectId: "prj_1",
        workspaceIds: ["w1", "w2"] as [string, string],
        branches: ["feat/w1", "feat/w2"] as [string | null, string | null],
        files: ["a.ts", "b.ts"],
        detectedAt: T0,
      },
    ];
    const cards = buildBoard(input({ overlaps }), opts).flatMap((c) => c.cards);
    const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
    expect(byKey["b:prj_1:feat/w1"]?.overlaps).toEqual([
      { branch: "feat/w2", files: ["a.ts", "b.ts"], conflicts: null },
    ]);
    expect(byKey["b:prj_1:feat/w2"]?.overlaps).toEqual([
      { branch: "feat/w1", files: ["a.ts", "b.ts"], conflicts: null },
    ]);
    expect(byKey["b:prj_1:feat/w3"]?.overlaps).toBeUndefined();
  });

  it("does not report a branch as overlapping itself across hosts, nor the same branch twice", () => {
    const opts = { scope: null, query: "", mode: "stage" as const, github: null };
    const data = input({
      workspaces: {
        ...input().workspaces,
        w1b: ws("w1b", { branch: "feat/w1", hostId: "hst_2", path: "/other/.worktrees/w1" }),
      },
      overlaps: [
        {
          id: "w1|w1b",
          projectId: "prj_1",
          workspaceIds: ["w1", "w1b"],
          branches: ["feat/w1", "feat/w1"],
          files: ["a.ts"],
          detectedAt: T0,
        },
        {
          id: "w1|w2",
          projectId: "prj_1",
          workspaceIds: ["w1", "w2"],
          branches: ["feat/w1", "feat/w2"],
          files: ["a.ts"],
          detectedAt: T0,
        },
        {
          id: "w1b|w2",
          projectId: "prj_1",
          workspaceIds: ["w1b", "w2"],
          branches: ["feat/w1", "feat/w2"],
          files: ["a.ts"],
          detectedAt: T0,
        },
      ],
    });
    const card = buildBoard(data, opts)
      .flatMap((c) => c.cards)
      .find((c) => c.key === "b:prj_1:feat/w1");
    expect(card?.overlaps).toEqual([{ branch: "feat/w2", files: ["a.ts"], conflicts: null }]);
  });

  it("labels conflicts and leaves out pairs that merge cleanly", () => {
    const card = (overlaps: NonNullable<BoardCard["overlaps"]>) =>
      ({ overlaps }) as unknown as BoardCard;
    expect(overlapChipOf(card([{ branch: "feat/a", files: ["x.ts"], conflicts: [] }]))).toBeNull();
    expect(overlapChipOf(card([{ branch: "feat/a", files: ["x.ts"], conflicts: null }]))).toEqual({
      label: "Overlaps feat/a",
      title: "feat/a: x.ts",
    });
    expect(
      overlapChipOf(
        card([
          { branch: "feat/a", files: ["x.ts", "y.ts"], conflicts: ["y.ts"] },
          { branch: "feat/b", files: ["x.ts"], conflicts: [] },
        ]),
      ),
    ).toEqual({ label: "Conflicts with feat/a", title: "feat/a: y.ts" });
    // A branch that only overlaps is not said to conflict.
    expect(
      overlapChipOf(
        card([
          { branch: "feat/a", files: ["y.ts"], conflicts: ["y.ts"] },
          { branch: "feat/b", files: ["x.ts"], conflicts: null },
          { branch: "feat/c", files: ["z.ts"], conflicts: ["z.ts"] },
        ]),
      )?.label,
    ).toBe("Conflicts with feat/a, feat/c; overlaps feat/b");
  });

  it("shows a main checkout only when it has a session", () => {
    const cols = buildBoard(
      input({
        sessions: { m: session("m", { workspaceId: "wm" }) } as Record<string, Session>,
      }),
      { scope: null, query: "", mode: "stage", github: null },
    );
    const main = cols[1]!.cards.find((c) => c.key === "b:prj_1:main")!;
    expect(main.branchLabel).toBeNull();
    const without = buildBoard(input({ sessions: {} }), {
      scope: null,
      query: "",
      mode: "stage",
      github: null,
    });
    expect(without[1]!.cards.some((c) => c.key === "b:prj_1:main")).toBe(false);
  });

  it("filters branches and issues by the scope and the search", () => {
    const other = buildBoard(input(), {
      scope: scope({ projectIds: ["prj_2"] }),
      query: "",
      mode: "stage",
      github: null,
    });
    expect(other.every((c) => c.cards.length === 0)).toBe(true);
    const found = buildBoard(input(), { scope: null, query: "#7", mode: "stage", github: null });
    expect(found[0]!.cards).toHaveLength(1);
  });

  it("refines both branches and issues only for an explicitly selected repository", () => {
    const data = input();
    const opts = { scope: null, query: "", mode: "stage" as const, github: null };
    expect(
      buildBoard(data, { ...opts, projectId: "prj_2" }).every((c) => c.cards.length === 0),
    ).toBe(true);
    expect(buildBoard(data, { ...opts, projectId: "prj_1" })).toEqual(buildBoard(data, opts));
  });

  it("a GitHub scope shows its issues, their branches and live sessions only", () => {
    const tv = { ...github(), projectIds: ["prj_1"] };
    const data = input({
      sessions: {
        a: session("a", { workspaceId: "w1", runtime: "running" }),
        s: session("s", { workspaceId: "w3", runtime: "stopped" }),
      } as Record<string, Session>,
      issues: {
        i0: issue("i0"),
        i2: issue("i2", { workspaceId: "w2" }),
        x: issue("x", { scopeId: "trk_2" }),
      },
    });
    const cols = buildBoard(data, { scope: tv, query: "", mode: "stage", github: null });
    expect(keys(cols)).toEqual({
      not_started: ["i:i0"],
      working: expect.arrayContaining(["b:prj_1:feat/w1", "b:prj_1:feat/w2"]),
      in_review: [],
      merged: [],
    });
    expect(cols[1]!.cards).toHaveLength(2);
    const card = (k: string) => cols[1]!.cards.find((c) => c.key === k)!;
    expect(card("b:prj_1:feat/w1").leaves).toBe(true);
    expect(card("b:prj_1:feat/w2").leaves).toBe(false);
  });

  it("retains linked issues without worktrees and sibling issues on the same branch", () => {
    const data = input({
      workspaces: { w1: ws("w1") },
      sessions: {},
      issues: {
        a: issue("a", { branch: "feat/w1" }),
        b: issue("b", { branch: "feat/w1", number: 8 }),
        remote: issue("remote", { branch: "feat/remote", number: 9 }),
      },
    });
    const cols = buildBoard(data, { scope: null, query: "", mode: "stage", github: null });
    const working = cols.find((col) => col.id === "working")!.cards;
    expect(working.map((card) => card.issue?.id).sort()).toEqual(["a", "b", "remote"]);
    expect(working.find((card) => card.issue?.id === "remote")).toMatchObject({
      branch: null,
      branchLabel: "feat/remote",
    });
    expect(cols[0]!.cards).toHaveLength(0);
  });

  it("keeps a pinned branch's foreign issue external rather than inspecting it in scope", () => {
    const data = input({
      workspaces: { w1: ws("w1") },
      sessions: { a: session("a", { workspaceId: "w1", runtime: "stopped" }) } as Record<
        string,
        Session
      >,
      issues: { foreign: issue("foreign", { scopeId: "trk_2", workspaceId: "w1" }) },
    });
    const pinned = scope({ mode: "pinned", sessionIds: ["a"] });
    const cols = buildBoard(data, { scope: pinned, query: "", mode: "stage", github: null });
    const card = cols.flatMap((col) => col.cards).find((c) => c.sessionId === "a")!;
    expect(card.issue?.id).toBe("foreign");
    expect(card.issueInspectable).toBe(false);
  });

  it("finds issue-only cards by source status and assignee", () => {
    const data = input({
      workspaces: {},
      sessions: {},
      issues: { a: issue("a", { board: board("Doing"), assignees: ["alice"] }) },
    });
    for (const query of ["doing", "alice"]) {
      const cols = buildBoard(data, { scope: null, query, mode: "stage", github: null });
      expect(cols[0]!.cards.map((card) => card.issue?.id)).toEqual(["a"]);
    }
  });

  it("uses the GitHub board's columns, with No status and Not on the board", () => {
    const issues = {
      i0: issue("i0", { board: board("Todo") }),
      i2: issue("i2", { workspaceId: "w2", board: board(null) }),
    };
    const cols = buildBoard(input({ issues }), {
      scope: null,
      query: "",
      mode: "github",
      github: github(),
    });
    expect(cols.map((c) => c.label)).toEqual(["Todo", "Doing", "No status", "Not on the board"]);
    expect(keys(cols)).toEqual({
      "o-Todo": ["i:i0"],
      "o-Doing": [],
      none: ["b:prj_1:feat/w2"],
      off: expect.arrayContaining(["b:prj_1:feat/w1", "b:prj_1:feat/w3"]),
    });
  });

  it("lists not-started issues by number and finds them by priority", () => {
    const ranked = (id: string, number: number, rank: number | null) =>
      issue(id, {
        number,
        board: rank === null ? null : { ...board("Todo"), priority: { name: `P${rank}`, rank } },
      });
    const issues = {
      none: ranked("none", 1, null),
      r2: ranked("r2", 2, 2),
      r0: ranked("r0", 3, 0),
    };
    const cols = buildBoard(input({ issues, workspaces: {}, sessions: {} }), {
      scope: null,
      query: "",
      mode: "stage",
      github: null,
    });
    expect(cols[0]!.cards.map((c) => c.key)).toEqual(["i:none", "i:r2", "i:r0"]);
    const found = buildBoard(input({ issues, workspaces: {}, sessions: {} }), {
      scope: null,
      query: "p0",
      mode: "stage",
      github: null,
    });
    expect(found[0]!.cards.map((c) => c.key)).toEqual(["i:r0"]);
  });

  it("hides an empty backlog column on the GitHub board", () => {
    const withBacklog = github({
      board: {
        projectNumber: 4,
        statusField: "Status",
        onStart: null,
        onReview: null,
        backlog: ["todo"],
      },
    });
    const run = (issues: Record<string, TrackedIssue>) =>
      buildBoard(input({ issues }), {
        scope: null,
        query: "",
        mode: "github",
        github: withBacklog,
      });
    const none = run({ i0: issue("i0", { board: board("Doing") }) });
    expect(none.map((c) => c.label)).toEqual(["Doing", "No status", "Not on the board"]);
    const some = run({ i0: issue("i0", { board: board("Todo") }) });
    expect(some.map((c) => c.label)).toContain("Todo");
  });

  it("offers the GitHub board only for a GitHub scope with a board", () => {
    const issues = [issue("i0", { board: board("Todo") })];
    expect(githubBoardOf(github(), issues)?.options).toHaveLength(2);
    expect(githubBoardOf(github(), issues)?.scope.id).toBe("trk_1");
    expect(githubBoardOf(scope(), issues)).toBeNull();
    expect(githubBoardOf(github({ board: null }), issues)).toBeNull();
    expect(githubBoardOf(github(), [issue("i0")])).toBeNull();
  });

  it("a stored tracker board mode reads as github", () => {
    expect(boardMode("tracker")).toBe("github");
    expect(boardMode("github")).toBe("github");
    expect(boardMode("stage")).toBe("stage");
    expect(boardMode(undefined)).toBe("stage");
  });

  it("allows only the drops that mean something", () => {
    const stage = buildBoard(input(), { scope: null, query: "", mode: "stage", github: null });
    const [notStarted, working, review] = stage;
    const issueCard = notStarted!.cards[0]!;
    const branchCard = working!.cards[0]!;
    expect(canDrop(issueCard, working!, "stage", null)).toMatchObject({ ok: false });
    expect(canDrop(issueCard, review!, "stage", null)).toMatchObject({ ok: false });
    expect(canDrop(branchCard, review!, "stage", null)).toEqual({
      ok: false,
      reason: "Moves when the branch or its pull request changes",
    });
    const issues = { i0: issue("i0", { board: board("Todo") }) };
    const cols = buildBoard(input({ issues }), {
      scope: null,
      query: "",
      mode: "github",
      github: github(),
    });
    const card = cols[0]!.cards[0]!;
    expect(canDrop(card, cols[1]!, "github", github())).toEqual({ ok: true });
    expect(canDrop(card, cols[1]!, "github", github({ writeBack: false }))).toEqual({
      ok: false,
      reason: "Write-back is off for this scope",
    });
    expect(canDrop(card, cols[2]!, "github", github())).toEqual({
      ok: false,
      reason: "Pick a board column",
    });
    const offCard = cols[3]!.cards[0]!;
    expect(canDrop(offCard, cols[1]!, "github", github())).toEqual({
      ok: false,
      reason: "This branch has no issue on the board",
    });
  });
});

describe("bulkTargets", () => {
  const card = (patch: Partial<BoardCard["branch"] & object> | null): BoardCard =>
    ({
      key: "k",
      issue: null,
      branch: patch === null ? null : { primary: null, extras: [], placements: [], ...patch },
    }) as unknown as BoardCard;
  const place = (id: string, provenance: Workspace["provenance"]) => ({
    workspace: ws(id, { provenance }),
  });

  it("collects primary and extra sessions once", () => {
    const a = session("s1");
    const b = session("s2");
    const c = session("s3");
    const out = bulkTargets([card({ primary: a, extras: [b] }), card({ primary: c, extras: [b] })]);
    expect(out.sessionIds).toEqual(["s1", "s2", "s3"]);
  });

  it("skips main checkouts and missing workspaces", () => {
    const out = bulkTargets([
      card({
        placements: [
          place("w1", "managed"),
          place("m1", "main"),
          { workspace: null },
          place("w1", "managed"),
        ] as never,
      }),
    ]);
    expect(out.workspaceIds).toEqual(["w1"]);
  });

  it("gives nothing for issue-only cards", () => {
    expect(bulkTargets([card(null)])).toEqual({ sessionIds: [], workspaceIds: [] });
  });
});

describe("staleSources", () => {
  const scope = (id: string, name: string, source: Partial<GitHubSource> | null): Scope =>
    ({
      id,
      name,
      source: source && {
        kind: "github",
        enabled: true,
        lastSyncedAt: T0,
        lastError: null,
        ...source,
      },
    }) as Scope;

  it("names each scope once, with why its issues cannot start", () => {
    const scopes = {
      a: scope("a", "Effort Curves", { lastError: "Resource not accessible by integration" }),
      b: scope("b", "vo", { enabled: false }),
    };
    expect(
      staleSources(
        [{ sourceId: "a" }, { sourceId: "a" }, { sourceId: "b" }, { sourceId: "gone" }],
        scopes,
      ),
    ).toEqual([
      { id: "a", name: "Effort Curves", problem: "Resource not accessible by integration" },
      { id: "b", name: "vo", problem: "its GitHub source is turned off" },
      { id: "gone", name: "A scope", problem: "its GitHub source was removed" },
    ]);
  });
});

describe("work board: started sessions", () => {
  const opts = { scope: null, query: "", mode: "stage" as const, github: null };
  const startedBy = (id: string) => ({ kind: "session" as const, sessionId: id });
  const wait = (sessionId: string, subscriberSessionId: string) => ({
    id: `w_${sessionId}`,
    sessionId,
    subscriberSessionId,
    trigger: "launch" as const,
    messageId: null,
    gate: "none" as const,
    gateRounds: 0,
    createdAt: T0,
  });
  const cardOf = (data: BoardInput, sessionId: string) =>
    buildBoard(data, opts)
      .flatMap((c) => c.cards)
      .find((c) => c.sessionId === sessionId);

  function family(): BoardInput {
    const base = input();
    return input({
      workspaces: {
        ...base.workspaces,
        w2: ws("w2", {
          git: { dirty: true, changedFiles: 2, ahead: 0, behind: 0, unmerged: false },
        }),
        w3: ws("w3", {
          git: { dirty: false, changedFiles: 0, ahead: 1, behind: 0, unmerged: true },
          github: { pullRequest: { number: 12, state: "OPEN" } },
        } as Partial<Workspace>),
      },
      sessions: {
        a: session("a", { workspaceId: "w1", runtime: "running" }),
        c1: session("c1", {
          workspaceId: "w2",
          startedBy: startedBy("a"),
          createdAt: "2026-11-01T10:00:00.000Z",
        }),
        c2: session("c2", {
          workspaceId: "w3",
          startedBy: startedBy("a"),
          createdAt: "2026-11-01T11:00:00.000Z",
        }),
      } as Record<string, Session>,
      attention: { x: attention("x", { sessionId: "c2" }) },
      families: { waits: [wait("c1", "a")], outcomes: [] },
    });
  }

  it("lists what a card's session started, with chips for each one's work", () => {
    const card = cardOf(family(), "a")!;
    expect(card.started?.map((r) => [r.session.id, r.chips])).toEqual([
      ["c1", ["awaited", "uncommitted"]],
      ["c2", ["commits", "PR #12 open", "needs you"]],
    ]);
    expect(card.started?.map((r) => r.attention)).toEqual([false, true]);
    expect(card.startedMore).toBeUndefined();
    expect(card.startedBy).toBeUndefined();
  });

  it("marks a started session whose own started session needs you", () => {
    const data = family();
    data.sessions.g1 = session("g1", { startedBy: startedBy("c1") });
    data.attention = { y: attention("y", { sessionId: "g1" }) };
    const card = cardOf(data, "a")!;
    // The grandchild has no row on the root's card: its question shows on c1's row.
    expect(card.started?.map((r) => [r.session.id, r.chips, r.attention])).toEqual([
      ["c1", ["awaited", "uncommitted", STARTED_NEEDS_YOU], false],
      ["c2", ["commits", "PR #12 open"], false],
    ]);
  });

  it("shows no started rows before families load, except those with chips of their own", () => {
    const { families: _, ...data } = family();
    const card = cardOf(data, "a")!;
    expect(card.started?.map((r) => r.chips)).toEqual([
      ["uncommitted"],
      ["commits", "PR #12 open", "needs you"],
    ]);
  });

  it("names the starter on the card of a started session", () => {
    expect(cardOf(family(), "c1")?.startedBy).toEqual({ id: "a", title: "Session a" });
    const orphan = family();
    delete orphan.sessions.a;
    expect(cardOf(orphan, "c1")?.startedBy).toEqual({ id: "a", title: null });
  });

  it("skips archived started sessions and caps the rest", () => {
    const base = family();
    const many: Record<string, Session> = { ...base.sessions };
    for (let n = 0; n < STARTED_LIMIT + 2; n++) {
      many[`m${n}`] = session(`m${n}`, {
        startedBy: startedBy("a"),
        createdAt: `2026-11-02T10:0${n}:00.000Z`,
      });
    }
    many.c1 = { ...many.c1!, archivedAt: T0 };
    const card = cardOf({ ...base, sessions: many }, "a")!;
    // c2 plus eight more, c1 archived: nine live, six shown.
    expect(card.started).toHaveLength(STARTED_LIMIT);
    expect(card.startedMore).toBe(3);
    expect(card.started?.[0]?.session.id).toBe("c2");
  });
});
