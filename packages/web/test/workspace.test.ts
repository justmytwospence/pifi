import { describe, expect, it } from "vitest";
import {
  BESIDE_MIN,
  besideWidth,
  fallbackTab,
  INITIAL_WORKSPACE,
  inspectorTabOf,
  moveWorkspace,
  projectWorkspace,
  RECENT_MAX,
  type WorkspaceAction,
  type WorkspaceFocus,
  type WorkspaceGeometry,
  type WorkspaceState,
} from "../src/features/code/workspace";

const doc = (id: string): WorkspaceFocus => ({ kind: "document", id });
const tab = (t: string): WorkspaceFocus => ({ kind: "inspector", tab: t as never });
const steps = (key: string): WorkspaceFocus => ({ kind: "steps", key });
const run = (...actions: WorkspaceAction[]): WorkspaceState =>
  actions.reduce(moveWorkspace, INITIAL_WORKSPACE);
const open = (focus: WorkspaceFocus): WorkspaceAction => ({ type: "open", focus });

describe("moveWorkspace", () => {
  it("opens a view and remembers the one before it once", () => {
    const s = run(open(tab("files")), open(doc("file:a")), open(tab("files")), open(doc("file:a")));
    expect(s.focus).toEqual(doc("file:a"));
    expect(s.recent).toEqual([tab("files")]);
  });

  it("opening the focused view again changes nothing", () => {
    const s = run(open(doc("file:a")));
    expect(moveWorkspace(s, open(doc("file:a")))).toBe(s);
  });

  it("close returns to what was shown before and forgets the closed view", () => {
    const s = run(open(tab("changes")), open(doc("diff:all:a")), { type: "close" });
    expect(s.focus).toEqual(tab("changes"));
    expect(s.recent).toEqual([]);
    // Closing something not focused only drops it from the history.
    const t = run(open(doc("file:a")), open(tab("files")), { type: "close", focus: doc("file:a") });
    expect(t).toEqual({ focus: tab("files"), recent: [] });
  });

  it("back never reopens a closed view", () => {
    const s = run(
      open(doc("a")),
      open(doc("b")),
      { type: "close", focus: doc("a") },
      {
        type: "back",
      },
    );
    expect(s).toEqual(INITIAL_WORKSPACE);
    expect(moveWorkspace(INITIAL_WORKSPACE, { type: "back" })).toBe(INITIAL_WORKSPACE);
  });

  it("bounds the history", () => {
    let s = INITIAL_WORKSPACE;
    for (let i = 0; i < RECENT_MAX + 5; i++) s = moveWorkspace(s, open(doc(`d${i}`)));
    expect(s.recent).toHaveLength(RECENT_MAX);
    expect(s.recent.at(-1)).toEqual(doc(`d${RECENT_MAX + 3}`));
  });

  it("reconcile drops vanished views and falls back for a missing panel", () => {
    const available = { tabs: ["changes", "task", "files"] as never[], documents: [], steps: [] };
    const gone = run(open(tab("files")), open(doc("x")), open(steps("work:1")), {
      type: "reconcile",
      available,
    });
    expect(gone).toEqual({ focus: tab("files"), recent: [] });
    // A removed extension panel lands on Details; a missing PR, MCP or family tab on Changes.
    expect(run(open(tab("adapter:p:x")), { type: "reconcile", available }).focus).toEqual(
      tab("task"),
    );
    expect(run(open(tab("pr")), { type: "reconcile", available }).focus).toEqual(tab("changes"));
    expect(fallbackTab("mcp")).toBe("changes");
    expect(fallbackTab("extensions")).toBe("task");
    // Details with its extensions open counts as Details.
    const ext = run(open(tab("extensions")));
    expect(moveWorkspace(ext, { type: "reconcile", available })).toBe(ext);
  });

  it("reset forgets everything (another session, sign-out)", () => {
    expect(run(open(doc("a")), { type: "reset" })).toEqual(INITIAL_WORKSPACE);
  });

  it("restores the last inspector tab instead of resetting to Changes", () => {
    expect(inspectorTabOf(INITIAL_WORKSPACE)).toBe("changes");
    expect(inspectorTabOf(run(open(tab("pr")), open(doc("a"))))).toBe("pr");
  });
});

describe("projectWorkspace", () => {
  const g = (over: Partial<WorkspaceGeometry> = {}): WorkspaceGeometry => ({
    width: 1100,
    breakpoint: "desktop",
    maximized: false,
    collapsed: false,
    short: false,
    hasContext: true,
    ...over,
  });
  const focused = run(open(doc("a")));

  it("shows nothing beside the conversation without a focus", () => {
    expect(projectWorkspace(INITIAL_WORKSPACE, g())).toBe("primary");
    expect(projectWorkspace(focused, g({ hasContext: false }))).toBe("primary");
  });

  it("puts a document beside the conversation only with room for both", () => {
    expect(projectWorkspace(focused, g({ width: BESIDE_MIN }))).toBe("beside");
    expect(projectWorkspace(focused, g({ width: BESIDE_MIN - 1 }))).toBe("overlay");
  });

  it("overlays on compact and short screens, whatever the width", () => {
    expect(projectWorkspace(focused, g({ breakpoint: "compact" }))).toBe("overlay");
    expect(projectWorkspace(focused, g({ short: true }))).toBe("overlay");
  });

  it("maximize takes priority; a collapsed inspector does not hide a document", () => {
    expect(projectWorkspace(focused, g({ maximized: true }))).toBe("focused");
    expect(projectWorkspace(focused, g({ collapsed: true }))).toBe("beside");
  });

  it("keeps the conversation at its minimum beside a document", () => {
    expect(besideWidth(1200, 640, 360, 1200)).toBe(640);
    expect(besideWidth(1000, 640, 360, 1200)).toBe(1000 - 420 - 6);
    expect(besideWidth(700, 640, 360, 1200)).toBe(274);
  });
});
