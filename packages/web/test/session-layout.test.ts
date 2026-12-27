import type { Panel } from "@pifi/protocol";
import { Puzzle } from "lucide-react";
import { describe, expect, it } from "vitest";
import { launchRequest } from "../src/features/code/CodeLayouts";
import { contributionViews, isBuiltinInspectorTab } from "../src/features/code/inspectorTabs";
import type { CommandEntry } from "../src/features/code/model";
import { panelShare } from "../src/features/code/PanelList";
import {
  LIST_BESIDE_MIN,
  navigationKey,
  READER_STATE,
  type ReaderGeometry,
  readerFrame,
  sidebarBeside,
} from "../src/features/code/sessionLayout";
import {
  commandTools,
  groupTools,
  panelAction,
  type ToolEntry,
} from "../src/features/code/toolEntries";
import { BESIDE_MIN, INITIAL_WORKSPACE, type WorkspaceFocus } from "../src/features/code/workspace";

const at = (focus: WorkspaceFocus) => ({ ...INITIAL_WORKSPACE, focus });
const doc = at({ kind: "document", id: "file:a" });
const list = at({ kind: "inspector", tab: "changes" });
const steps = at({ kind: "steps", key: "w1" });

describe("readerFrame", () => {
  const g = (over: Partial<ReaderGeometry> = {}): ReaderGeometry => ({
    width: 1100,
    breakpoint: "desktop",
    maximized: false,
    short: false,
    inMain: false,
    ...over,
  });

  it("shows nothing until something is asked for, or before the width is known", () => {
    expect(readerFrame(INITIAL_WORKSPACE, g())).toBe("closed");
    expect(readerFrame(list, g({ width: 0 }))).toBe("closed");
  });

  it("splits only where both fit; a list needs less room than a document", () => {
    expect(readerFrame(doc, g({ width: BESIDE_MIN }))).toBe("beside");
    expect(readerFrame(doc, g({ width: BESIDE_MIN - 1 }))).toBe("place");
    expect(readerFrame(list, g({ width: LIST_BESIDE_MIN }))).toBe("beside");
    expect(readerFrame(list, g({ width: LIST_BESIDE_MIN - 1 }))).toBe("drawer");
  });

  it("never splits on compact or a phone on its side", () => {
    for (const over of [{ breakpoint: "compact" as const }, { short: true }]) {
      expect(readerFrame(list, g(over))).toBe("drawer");
      expect(readerFrame(steps, g(over))).toBe("drawer");
      expect(readerFrame(doc, g(over))).toBe("place");
    }
  });

  it("is a page on a phone, whatever is read", () => {
    for (const s of [list, doc, steps])
      expect(readerFrame(s, g({ breakpoint: "mobile", width: 0 }))).toBe("page");
  });

  it("honors a maximized document and Document in main pane", () => {
    expect(readerFrame(doc, g({ maximized: true }))).toBe("place");
    expect(readerFrame(doc, g({ inMain: true }))).toBe("place");
    expect(readerFrame(list, g({ inMain: true }))).toBe("beside");
  });
});

describe("the sidebar beside the rest", () => {
  const g = (over: Partial<ReaderGeometry> = {}): ReaderGeometry => ({
    width: 1100,
    breakpoint: "desktop",
    maximized: false,
    short: false,
    inMain: false,
    ...over,
  });
  const open = (focus: WorkspaceFocus) => ({
    ...at(focus),
    panels: { open: true, expanded: ["files" as const], heights: {}, asked: 1 },
  });
  const file: WorkspaceFocus = { kind: "document", id: "file:a" };

  it("stays while the conversation or a document has the focus, which then takes the main place", () => {
    expect(sidebarBeside(open({ kind: "primary" }), g())).toBe(true);
    expect(sidebarBeside(open(file), g())).toBe(true);
    expect(readerFrame(open(file), g())).toBe("place");
    expect(sidebarBeside(at({ kind: "primary" }), g())).toBe(false);
  });

  it("steps aside for a maximized document, a run's steps and a narrow window", () => {
    expect(sidebarBeside(open(file), g({ maximized: true }))).toBe(false);
    expect(sidebarBeside(open({ kind: "steps", key: "w1" }), g())).toBe(false);
    expect(sidebarBeside(open(file), g({ breakpoint: "compact" }))).toBe(false);
    expect(sidebarBeside(open(file), g({ width: LIST_BESIDE_MIN - 1 }))).toBe(false);
  });

  it("shares its height between the open views, with some of the list below in sight", () => {
    expect(panelShare(0, 2)).toBe(260);
    expect(panelShare(800, 1)).toBe(800 - 160 - 42);
    expect(panelShare(900, 2)).toBe((900 - 160) / 2 - 42);
    expect(panelShare(800, 4)).toBe(260);
    expect(panelShare(150, 1)).toBe(120);
  });
});

describe("navigationKey", () => {
  it("is the entry a link made, through the entries the session's views push over it", () => {
    expect(navigationKey("nav", { key: "a", state: null })).toBe("a");
    expect(navigationKey("nav", { key: "b", state: READER_STATE })).toBe("a");
    expect(navigationKey("nav", { key: "c", state: { syImagePushed: true } })).toBe("a");
    expect(navigationKey("nav", { key: "a", state: null })).toBe("a");
    expect(navigationKey("nav", { key: "d", state: null })).toBe("d");
    expect(navigationKey("other", { key: "e", state: READER_STATE })).toBe("e");
  });
});

describe("launchRequest", () => {
  it("reads an address, with its whole location", () => {
    expect(
      launchRequest({
        search: "?launch=new&projectId=p&hostId=h&checkoutId=c&workspaceId=w",
        state: null,
      }),
    ).toEqual({ projectId: "p", hostId: "h", checkoutId: "c", workspaceId: "w" });
    expect(launchRequest({ search: "?launch=new", state: null })).toEqual({ projectId: null });
  });

  it("adds what only the app's own links carry", () => {
    expect(
      launchRequest({
        search: "?launch=new&projectId=p&hostId=h",
        state: { newSession: true, mode: "issue", projectId: "p", browseRepository: true },
      }),
    ).toEqual({ projectId: "p", hostId: "h", mode: "issue", browseRepository: true });
  });

  it("is nothing for any other navigation", () => {
    expect(launchRequest({ search: "?tab=changes", state: { syBack: true } })).toBeNull();
  });
});

const panel = (over: { id: string; title: string } & Record<string, unknown>): Panel => {
  const { id, title, ...contribution } = over;
  return {
    adapterId: "todo",
    sessionId: "s",
    slot: id,
    title,
    node: { t: "text", text: "x" },
    contribution: { id, ...contribution },
  } as unknown as Panel;
};

describe("contributionViews", () => {
  const views = (panels: Panel[], live = true) =>
    contributionViews(panels, live).map((v) => [v.panel.slot, v.group, v.detail]);

  it("lists panels, and trackers with something to open, by what they are", () => {
    expect(
      views([
        panel({ id: "map", title: "Map", placement: "session.panel" }),
        panel({
          id: "jobs",
          title: "Jobs",
          placement: "composer.tracker",
          tracker: { status: "running", count: "2" },
        }),
        panel({
          id: "mode",
          title: "Mode",
          placement: "composer.tracker",
          tracker: { role: "control" },
        }),
        panel({
          id: "quiet",
          title: "Quiet",
          placement: "composer.tracker",
          tracker: { detail: false },
        }),
        panel({ id: "cmd", title: "Cmd", placement: "slash.command" }),
      ]),
    ).toEqual([
      ["map", "Extensions", undefined],
      ["jobs", "Running work", "running · 2"],
      ["mode", "Extensions", undefined],
    ]);
  });

  it("shows a panel and its tracker as one view", () => {
    expect(
      views([
        panel({ id: "panel", title: "Todo", placement: "session.panel" }),
        panel({
          id: "tracker",
          title: "Todo",
          placement: "composer.tracker",
          tracker: { count: "2/5", step: "Tests" },
        }),
      ]),
    ).toEqual([["panel", "Running work", "2/5 · Tests"]]);
  });

  it("says nothing is running once Pi is gone", () => {
    const jobs = panel({
      id: "jobs",
      title: "Jobs",
      placement: "composer.tracker",
      tracker: { status: "running" },
    });
    expect(views([jobs], false)).toEqual([["jobs", "Running work", undefined]]);
  });
});

describe("Tools entries", () => {
  const entry = (over: Partial<ToolEntry>): ToolEntry => ({
    id: over.label ?? "x",
    label: "x",
    group: "Session",
    icon: Puzzle,
    run: () => {},
    ...over,
  });
  const labels = (entries: ToolEntry[], q: string) =>
    groupTools(entries, q).map((g) => [g.group, ...g.entries.map((e) => e.label)]);
  const all = [
    entry({ label: "Details", keywords: ["branch"] }),
    entry({ label: "/review", group: "Extensions", detail: "Review a branch", searchOnly: true }),
    entry({ label: "Changes", group: "Project" }),
  ];

  it("groups in one order and leaves empty groups and the long tail out", () => {
    expect(labels(all, " ")).toEqual([
      ["Project", "Changes"],
      ["Session", "Details"],
    ]);
  });

  it("searches names, details and keywords by every word", () => {
    expect(labels(all, "Branch")).toEqual([
      ["Extensions", "/review"],
      ["Session", "Details"],
    ]);
    expect(labels(all, "review branch")).toEqual([["Extensions", "/review"]]);
    expect(labels(all, "nothing")).toEqual([]);
  });

  it("runs an extension's plain command, writes the rest, and leaves out the terminal's", () => {
    const c = (
      name: string,
      source: CommandEntry["source"],
      argumentHint: string | null = null,
    ) => ({
      name,
      source,
      argumentHint,
      description: null,
    });
    expect(
      commandTools([
        c("handoff", "extension"),
        c("steer", "extension", "<message>"),
        c("fix", "prompt"),
        c("compact", "pifi"),
        c("settings", "terminal"),
      ]).map((t) => [t.name, t.mode, t.searchOnly]),
    ).toEqual([
      ["handoff", "run", false],
      ["steer", "insert", false],
      ["fix", "insert", true],
      ["compact", "insert", true],
    ]);
  });

  it("takes a composer action with what it asks of the client", () => {
    const p = {
      node: { t: "actions", actions: [{ id: "stop", label: "Stop", tone: "danger", insert: "x" }] },
    } as unknown as Panel;
    expect(panelAction(p)).toEqual({
      id: "stop",
      danger: true,
      disabled: false,
      effects: { insert: "x" },
    });
    expect(panelAction({ node: { t: "text", text: "" } } as unknown as Panel)).toBeNull();
  });
});

it("keeps every tab an address could name", () => {
  for (const tab of ["changes", "history", "files", "task", "extensions", "pr", "mcp", "sessions"])
    expect(isBuiltinInspectorTab(tab)).toBe(true);
  expect(isBuiltinInspectorTab("adapter:x")).toBe(false);
});
