import type { CatalogConnectionStatus, GitHubSource, Scope } from "@switchyard/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { GitHubSourceFields } from "../src/features/scopes/GitHubSourceFields";
import {
  bodyOf,
  draftOf,
  sourceFacts,
  validateDraft,
} from "../src/features/scopes/githubSourceLogic";

const T = "2026-11-02T10:00:00.000Z";
const source = (over: Partial<GitHubSource> = {}): GitHubSource => ({
  kind: "github",
  connectionId: "cat_1",
  owner: "VO-Health",
  repositories: ["VO-Health/datasync"],
  board: { projectNumber: 1, statusField: "Status", onStart: "In Progress", onReview: null },
  writeBack: true,
  moveShared: true,
  enabled: true,
  login: "me",
  lastSyncedAt: T,
  lastError: null,
  ...over,
});
/** A GitHub scope named "vo" with this source. */
const fed = (over: Partial<GitHubSource> = {}): Scope => ({
  id: "trk_1",
  name: "vo",
  mode: "all",
  projectIds: [],
  hostIds: null,
  sessionIds: [],
  source: source(over),
  createdAt: T,
  updatedAt: T,
});

describe("GitHub scope form", () => {
  it("round-trips a GitHub scope through the draft", () => {
    const t = fed();
    expect(bodyOf(draftOf(t, "cat_x"))).toEqual({
      name: "vo",
      source: {
        connectionId: "cat_1",
        owner: "VO-Health",
        repositories: ["VO-Health/datasync"],
        extraRepositories: [],
        board: {
          projectNumber: 1,
          statusField: "Status",
          onStart: "In Progress",
          onReview: null,
          backlog: [],
          priorityField: null,
        },
        follow: "assigned",
        writeBack: true,
        moveShared: true,
        worktrees: true,
        enabled: true,
      },
    });
    const followed = fed({
      follow: "board",
      board: {
        projectNumber: 4,
        statusField: "Status",
        onStart: null,
        onReview: null,
        backlog: ["Backlog", "Icebox"],
      },
    });
    const ranked = fed({
      board: {
        projectNumber: 1,
        statusField: "Status",
        onStart: null,
        onReview: null,
        priorityField: "Priority",
      },
    });
    expect(bodyOf(draftOf(ranked, "cat_x")).source.board?.priorityField).toBe("Priority");
    expect(sourceFacts(ranked.source!, "octocat")[2]).toEqual([
      "Board",
      "#1, field Status, priority Priority",
    ]);
    expect(draftOf(followed, "cat_x")).toMatchObject({
      follow: "board",
      backlog: "Backlog, Icebox",
    });
    expect(bodyOf(draftOf(followed, "cat_x")).source).toMatchObject({
      follow: "board",
      board: { backlog: ["Backlog", "Icebox"] },
    });
    expect(bodyOf({ ...draftOf(followed, "cat_x"), board: "" }).source.follow).toBe("assigned");
    expect(draftOf(null, "cat_x")).toMatchObject({
      connectionId: "cat_x",
      statusField: "Status",
    });
    expect(bodyOf(draftOf(null, "cat_x")).source.extraRepositories).toEqual([]);
    // Connecting GitHub to a scope of chosen projects keeps its name and starts from defaults.
    const plain: Scope = { ...fed(), name: "scratch", source: null };
    expect(draftOf(plain, "cat_x")).toMatchObject({
      name: "scratch",
      connectionId: "cat_x",
      owner: "",
    });
    const extra = fed({ extraRepositories: ["other/lib", "other/app"] });
    expect(bodyOf(draftOf(extra, "cat_x")).source.extraRepositories).toEqual([
      "other/lib",
      "other/app",
    ]);
  });

  it("drops the board and write-back without a board number", () => {
    const d = { ...draftOf(fed(), "cat_x"), board: " ", repositories: "\n" };
    expect(bodyOf(d).source).toMatchObject({ board: null, writeBack: false, repositories: null });
  });

  it("explains each invalid field", () => {
    const ok = draftOf(fed(), "cat_x");
    expect(validateDraft(ok)).toEqual({});
    expect(validateDraft({ ...ok, name: " " }).name).toBe("Enter a name.");
    expect(validateDraft({ ...ok, name: "x".repeat(61) }).name).toBe("Use 60 characters or fewer.");
    expect(validateDraft({ ...ok, connectionId: "" }).connectionId).toBe(
      "Choose a GitHub connection.",
    );
    expect(validateDraft({ ...ok, owner: "-bad" }).owner).toBe(
      "Enter a GitHub organization or user name.",
    );
    expect(validateDraft({ ...ok, repositories: "nope" }).repositories).toBe(
      "Use owner/name, one per line.",
    );
    expect(validateDraft({ ...ok, extraRepositories: "nope" }).extraRepositories).toBe(
      "Use owner/name, one per line.",
    );
    const many = Array.from({ length: 21 }, (_, i) => `o/r${i}`).join("\n");
    expect(validateDraft({ ...ok, extraRepositories: many }).extraRepositories).toBe(
      "Use 20 repositories or fewer.",
    );
    const columns = Array.from({ length: 21 }, (_, i) => `c${i}`).join(",");
    expect(validateDraft({ ...ok, backlog: columns }).backlog).toBe("Use 20 columns or fewer.");
    expect(validateDraft({ ...ok, board: "0" }).board).toBe(
      "Enter the board's number, as in its URL.",
    );
  });

  it("states the facts", () => {
    expect(sourceFacts(source(), "octocat")).toEqual([
      ["GitHub", "VO-Health: VO-Health/datasync"],
      ["Connection", "octocat, signed in as me"],
      ["Board", "#1, field Status"],
      ["Moves cards", 'To "In Progress" when work starts'],
    ]);
    const plain = sourceFacts(
      source({ repositories: null, board: null, writeBack: false, login: null }),
      "octocat",
    );
    expect(
      sourceFacts(source({ repositories: null, extraRepositories: ["other/lib"] }), "octocat")[0],
    ).toEqual(["GitHub", "VO-Health (all repositories), plus other/lib"]);
    expect(plain).toEqual([
      ["GitHub", "VO-Health (all repositories)"],
      ["Connection", "octocat, not synced yet"],
    ]);
    expect(sourceFacts(source({ connectionId: null, hostId: "hst_1", login: null }))[1]).toEqual([
      "Connection",
      "Not connected (select a GitHub connection)",
    ]);
    const board = { projectNumber: 4, statusField: "Status", onStart: null, onReview: null };
    const facts = sourceFacts(
      source({ follow: "board", board: { ...board, backlog: ["Backlog"] } }),
      "octocat",
    );
    expect(facts[2]).toEqual(["Board", "#4, field Status; hides Backlog until started"]);
    expect(
      sourceFacts(
        source({
          moveShared: false,
          board: { projectNumber: 1, statusField: "Status", onStart: null, onReview: "Review" },
        }),
        "octocat",
      )[3],
    ).toEqual(["Moves cards", 'To "Review" when a pull request opens; never shared cards']);
  });

  it("renders GitHub connections without gh CLI hints", () => {
    const connections: CatalogConnectionStatus[] = [
      {
        id: "cat_1",
        kind: "github_app",
        account: "spencer",
        accountType: "personal",
        state: "ready",
        lastSyncedAt: T,
        lastError: null,
        installUrl: null,
        manageUrl: null,
        selection: null,
      },
      {
        id: "cat_2",
        kind: "pat",
        account: "work-user",
        accountType: "personal",
        state: "ready",
        lastSyncedAt: T,
        lastError: null,
        installUrl: null,
        manageUrl: "https://github.com/settings/tokens",
        selection: { owners: ["vcomedia"], repositories: [] },
      },
    ];
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(GitHubSourceFields, {
          draft: draftOf(fed(), "cat_1"),
          errors: {},
          set: vi.fn(),
          connections,
          columns: [],
        }),
      ),
    );
    expect(html).toContain("GitHub connection");
    expect(html).toContain("spencer (GitHub App)");
    expect(html).toContain("work-user (Personal token)");
    expect(html).not.toContain("gh auth refresh");
    expect(html).not.toContain("gh login");
  });
});
