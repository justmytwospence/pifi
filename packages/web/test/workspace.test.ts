import { describe, expect, it } from "vitest";
import { useDocuments } from "../src/features/code/documents";
import {
  canStepWithin,
  leaveFocus,
  showConversation,
  stepWorkspace,
  useWorkspaceStore,
} from "../src/features/code/useWorkspace";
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
    expect(t).toMatchObject({ focus: tab("files"), recent: [], forward: [] });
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
    expect(s).toEqual({ ...INITIAL_WORKSPACE, forward: [doc("b")] });
    expect(moveWorkspace(INITIAL_WORKSPACE, { type: "back" })).toBe(INITIAL_WORKSPACE);
  });

  it("goes forward to what Back left, until something else is opened", () => {
    const back = run(open(tab("files")), open(doc("a")), open(doc("b")), { type: "back" });
    expect(back).toMatchObject({ focus: doc("a"), recent: [tab("files")], forward: [doc("b")] });
    const again = moveWorkspace(moveWorkspace(back, { type: "back" }), { type: "forward" });
    expect(again).toMatchObject({ ...back, panels: { expanded: ["files"] } });
    expect(moveWorkspace(back, { type: "forward" })).toMatchObject({
      focus: doc("b"),
      recent: [tab("files"), doc("a")],
      forward: [],
    });
    expect(moveWorkspace(back, open(doc("a")))).toBe(back);
    expect(moveWorkspace(back, open(doc("c"))).forward).toEqual([]);
    expect(moveWorkspace(INITIAL_WORKSPACE, { type: "forward" })).toBe(INITIAL_WORKSPACE);
  });

  it("goes back to the conversation and forward from it", () => {
    const s = run(open(doc("a")), { type: "back" });
    expect(s).toEqual({ ...INITIAL_WORKSPACE, forward: [doc("a")] });
    expect(moveWorkspace(s, { type: "forward" })).toEqual(run(open(doc("a"))));
  });

  it("drops closed and vanished views from both directions", () => {
    const s = run(open(doc("a")), open(doc("b")), open(doc("c")), { type: "back" });
    expect(moveWorkspace(s, { type: "close", focus: doc("c") }).forward).toEqual([]);
    const left = moveWorkspace(s, {
      type: "reconcile",
      available: { tabs: [], documents: ["b"], steps: [] },
    });
    expect(left).toMatchObject({ focus: doc("b"), recent: [], forward: [] });
    expect(run(open(doc("a")), { type: "back" }, { type: "reset" })).toEqual(INITIAL_WORKSPACE);
  });

  it("bounds what is ahead too", () => {
    let s = INITIAL_WORKSPACE;
    for (let i = 0; i < RECENT_MAX + 5; i++) s = moveWorkspace(s, open(doc(`d${i}`)));
    for (let i = 0; i < RECENT_MAX + 5; i++) s = moveWorkspace(s, { type: "back" });
    expect(s.focus).toEqual({ kind: "primary" });
    expect(s.forward).toHaveLength(RECENT_MAX);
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
    expect(gone).toMatchObject({ focus: tab("files"), recent: [], forward: [] });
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

describe("the sidebar's panels", () => {
  const toggle = (t: string): WorkspaceAction => ({ type: "togglePanel", tab: t as never });

  it("opens views next to each other, and closes one without the others", () => {
    const s = run(open(tab("tools")), toggle("files"), toggle("changes"));
    expect(s.panels).toMatchObject({ open: true, expanded: ["files", "changes"] });
    expect(s.focus).toEqual(tab("changes"));
    const one = moveWorkspace(s, toggle("files"));
    expect(one.panels.expanded).toEqual(["changes"]);
    expect(one.focus).toEqual(tab("changes"));
    // The focused one leaves the list itself.
    expect(moveWorkspace(one, toggle("changes"))).toMatchObject({
      focus: tab("tools"),
      panels: { open: true, expanded: [] },
    });
  });

  it("is never one of its own views", () => {
    const s = run(open(tab("tools")));
    expect(s.panels).toMatchObject({ open: true, expanded: [] });
    expect(moveWorkspace(s, toggle("tools"))).toBe(s);
  });

  it("asks again for a view that is open, and reopens one that was closed", () => {
    const s = run(open(tab("files")));
    const again = moveWorkspace(s, open(tab("files")));
    expect(again.panels.expanded).toEqual(["files"]);
    expect(again.panels.asked).toBe(s.panels.asked + 1);
    const back = run(open(tab("files")), open(tab("changes")), toggle("files"), { type: "back" });
    expect(back.focus).toEqual(tab("files"));
    expect(back.panels.expanded).toEqual(["changes", "files"]);
  });

  it("shows a view beside the document that is read, one Back away", () => {
    const s = run(open(doc("a")), { type: "revealPanel", tab: "files" });
    expect(s).toMatchObject({ focus: doc("a"), recent: [tab("files")] });
    expect(s.panels).toMatchObject({ open: true, expanded: ["files"] });
    expect(inspectorTabOf(s)).toBe("files");
  });

  it("closes with its setup kept", () => {
    const height: WorkspaceAction = { type: "resizePanel", tab: "files", height: 300 };
    const s = run(open(tab("files")), height, { type: "closePanels" });
    expect(s.focus).toEqual({ kind: "primary" });
    expect(s.panels).toMatchObject({ open: false, expanded: ["files"], heights: { files: 300 } });
    expect(moveWorkspace(s, open(tab("tools"))).panels).toMatchObject({
      open: true,
      expanded: ["files"],
    });
    const reading = run(open(tab("files")), open(doc("a")), { type: "closePanels" });
    expect(reading.focus).toEqual(doc("a"));
    expect(
      moveWorkspace(s, { type: "resizePanel", tab: "files", height: null }).panels.heights,
    ).toEqual({});
  });

  it("drops a view that went away, and opens nothing in its place", () => {
    const available = { tabs: ["changes", "task", "files"] as never[], documents: [], steps: [] };
    const s = run(open(tab("files")), open(tab("adapter:p:x")), { type: "reconcile", available });
    expect(s.panels.expanded).toEqual(["files"]);
    expect(s.focus).toEqual(tab("task"));
  });
});

describe("stepWorkspace", () => {
  const id = "ses_step";
  const file = (path: string) => ({ kind: "file", path }) as const;

  it("shows a document it lands on and puts away the one it leaves", () => {
    const docs = useDocuments.getState();
    const open = (f: WorkspaceFocus) =>
      useWorkspaceStore.getState().dispatch(id, { type: "open", focus: f });
    open(tab("files"));
    docs.open(id, file("a"), true);
    open(doc("file:a"));
    docs.open(id, file("b"), true);
    open(doc("file:b"));
    expect(stepWorkspace(id, "back")).toEqual(doc("file:a"));
    expect(useDocuments.getState().sessions[id]!.active).toBe("file:a");
    expect(stepWorkspace(id, "back")).toEqual(tab("files"));
    expect(useDocuments.getState().sessions[id]).toMatchObject({ active: null });
    expect(useDocuments.getState().sessions[id]!.docs).toHaveLength(2);
    expect(stepWorkspace(id, "forward")).toEqual(doc("file:a"));
    expect(useDocuments.getState().sessions[id]!.active).toBe("file:a");
  });
});

describe("leaving what is read", () => {
  const id = "ses_leave";
  const store = () => useWorkspaceStore.getState();
  const show = (f: WorkspaceFocus) => store().dispatch(id, { type: "open", focus: f });
  const focus = () => store().sessions[id]!.focus;

  it("returns along the way there, and stops at the conversation", () => {
    show(tab("tools"));
    show(tab("changes"));
    show(doc("file:a"));
    expect(canStepWithin(id)).toBe(true);
    leaveFocus(id, doc("file:a"));
    expect(focus()).toEqual(tab("changes"));
    stepWorkspace(id, "back");
    expect(focus()).toEqual(tab("tools"));
    expect(canStepWithin(id)).toBe(false);
  });

  it("does not bring back a view that was put away before", () => {
    show(tab("changes"));
    showConversation(id);
    expect(canStepWithin(id)).toBe(false);
    show({ kind: "steps", key: "w1" });
    expect(canStepWithin(id)).toBe(false);
    leaveFocus(id, { kind: "steps", key: "w1" });
    expect(focus()).toEqual({ kind: "primary" });
    // Back in the history still finds it.
    expect(stepWorkspace(id, "back")).toEqual(tab("changes"));
  });

  it("gives the conversation its place without closing the open files", () => {
    useDocuments.getState().open(id, { kind: "file", path: "a" }, true);
    show(doc("file:a"));
    showConversation(id);
    expect(useDocuments.getState().sessions[id]).toMatchObject({ active: null });
    expect(useDocuments.getState().sessions[id]!.docs).toHaveLength(1);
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
