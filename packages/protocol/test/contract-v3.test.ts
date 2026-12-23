import { describe, expect, it } from "vitest";
import {
  downgradeV3UINode,
  FULL_UI_READER,
  type Panel,
  projectPanel,
  type UINode,
  V1_UI_READER,
  validateContribution,
  validateUINode,
  withoutQuota,
} from "../src/index.js";

const panel = (node: UINode, contribution: Panel["contribution"]): Panel => ({
  sessionId: "s",
  adapterId: "a",
  slot: "@slot/x",
  title: "X",
  node,
  webRenderer: false,
  mobileFallback: "x",
  contribution,
  updatedAt: "2026-01-01T00:00:00Z",
});

describe("adapter.ui.v3", () => {
  it("validates log nodes and action effects", () => {
    expect(validateUINode({ t: "log", path: "/tmp/x.log", live: true })).toEqual({
      t: "log",
      path: "/tmp/x.log",
      live: true,
    });
    expect(() => validateUINode({ t: "log", path: "relative.log" })).toThrow();
    const node = validateUINode({
      t: "actions",
      actions: [{ id: "a", label: "A", insert: "hello", takeDraft: true, openPanel: "bg-output" }],
    });
    expect(node).toMatchObject({
      actions: [{ insert: "hello", takeDraft: true, openPanel: "bg-output" }],
    });
    expect(() =>
      validateUINode({ t: "actions", actions: [{ id: "a", label: "A", openPanel: "bad id" }] }),
    ).toThrow();
  });

  it("validates composer actions and tracker.detail", () => {
    const ok = validateContribution("stash-draft", {
      placement: "composer.action",
      title: "Stash draft",
      mobileFallback: "Stash",
      node: { t: "actions", actions: [{ id: "push", label: "Stash draft", takeDraft: true }] },
    });
    expect(ok.descriptor.placement).toBe("composer.action");
    expect(() =>
      validateContribution("two", {
        placement: "composer.action",
        title: "Two",
        mobileFallback: "two",
        node: {
          t: "actions",
          actions: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
      }),
    ).toThrow(/one action/);
    const tracker = validateContribution("cache", {
      placement: "composer.tracker",
      title: "Cache",
      mobileFallback: "cache",
      node: { t: "text", text: "cache" },
      tracker: { count: "1:00", detail: false },
    });
    expect(tracker.descriptor.tracker).toEqual({ count: "1:00", detail: false });
  });

  it("downgrades v3 nodes for older readers", () => {
    const tree: UINode = {
      t: "section",
      children: [
        { t: "log", path: "/tmp/x.log" },
        {
          t: "actions",
          actions: [
            { id: "load", label: "Load", insert: "hello" },
            { id: "open", label: "Open", openPanel: "bg-output" },
          ],
        },
        {
          t: "rows",
          rows: [{ title: "a", actions: [{ id: "x", label: "X", takeDraft: true }] }],
        },
      ],
    };
    expect(downgradeV3UINode(tree)).toEqual({
      t: "section",
      children: [
        { t: "text", text: "Log: /tmp/x.log", tone: "muted" },
        { t: "actions", actions: [{ id: "open", label: "Open" }] },
        { t: "rows", rows: [{ title: "a" }] },
      ],
    });
    expect(downgradeV3UINode({ t: "text", text: "hi" })).toEqual({ t: "text", text: "hi" });
    const plain: UINode = { t: "section", children: [{ t: "text", text: "hi" }] };
    expect(downgradeV3UINode(plain)).toBe(plain);
    expect(
      downgradeV3UINode({ t: "actions", actions: [{ id: "a", label: "A", insert: "x" }] }),
    ).toEqual({ t: "section", children: [] });
  });

  it("projects panels for readers without v3 and leaves v3 readers alone", () => {
    const action = panel(
      { t: "actions", actions: [{ id: "push", label: "Stash", takeDraft: true }] },
      { id: "stash-draft", placement: "composer.action" },
    );
    const old = { ...FULL_UI_READER, v3: false };
    expect(projectPanel(action, old)).toMatchObject({ node: null, webRenderer: false });
    expect(projectPanel(action, old).contribution).toBeUndefined();
    expect(projectPanel(action, FULL_UI_READER)).toEqual(action);

    const tracker = panel(
      { t: "text", text: "x" },
      { id: "c", placement: "composer.tracker", tracker: { count: "1", detail: false } },
    );
    expect(projectPanel(tracker, old).contribution?.tracker).toEqual({ count: "1" });
    expect(projectPanel(tracker, FULL_UI_READER)).toEqual(tracker);
    expect(projectPanel(tracker, V1_UI_READER).contribution?.tracker).toBeUndefined();
  });
});

describe("adapter.ui.v4 keyboard.shortcut", () => {
  const node: UINode = {
    t: "actions",
    actions: [{ id: "workflow:cycle", label: "Cycle workflow" }],
  };
  const input = (extra: object = {}) => ({
    placement: "keyboard.shortcut",
    title: "Cycle workflow",
    mobileFallback: "Cycle workflow",
    node,
    keys: "shift+tab",
    ...extra,
  });

  it("validates with keys and refuses a missing, malformed or misplaced one", () => {
    expect(validateContribution("cycle", input()).descriptor.keys).toBe("shift+tab");
    expect(() => validateContribution("cycle", input({ keys: undefined }))).toThrow();
    expect(() => validateContribution("cycle", input({ keys: "Shift+Tab" }))).toThrow();
    expect(() => validateContribution("cycle", input({ actionId: "x" }))).toThrow();
    expect(() =>
      validateContribution("cycle", input({ node: { t: "text", text: "x" } })),
    ).toThrow();
    expect(() =>
      validateContribution("cycle", { ...input(), placement: "composer.action" }),
    ).toThrow();
  });

  it("is removed for a reader without v4", () => {
    const shortcut = panel(node, { id: "cycle", placement: "keyboard.shortcut", keys: "alt+a" });
    const old = { ...FULL_UI_READER, v4: false };
    expect(projectPanel(shortcut, old)).toMatchObject({ node: null, webRenderer: false });
    expect(projectPanel(shortcut, old).contribution).toBeUndefined();
    expect(projectPanel(shortcut, FULL_UI_READER)).toEqual(shortcut);
  });
});

describe("adapter.ui.v5 tracker tone and icon", () => {
  const input = (tracker: object) => ({
    placement: "composer.tracker",
    title: "Mode",
    node: { t: "text", text: "x" } as UINode,
    mobileFallback: "x",
    tracker,
  });

  it("validates a tone and an icon and refuses unknown ones", () => {
    const tracker = { count: "plan · auto", role: "control", tone: "info", icon: "map" };
    expect(validateContribution("mode", input(tracker)).descriptor.tracker).toEqual(tracker);
    expect(() => validateContribution("mode", input({ tone: "purple" }))).toThrow();
    expect(() => validateContribution("mode", input({ icon: "rocket" }))).toThrow();
  });

  it("is stripped for a reader without v5 and kept otherwise", () => {
    const tracker = panel(
      { t: "text", text: "x" },
      {
        id: "mode",
        placement: "composer.tracker",
        tracker: { count: "plan", tone: "info", icon: "map" },
      },
    );
    const old = { ...FULL_UI_READER, v5: false };
    expect(projectPanel(tracker, old).contribution?.tracker).toEqual({ count: "plan" });
    expect(projectPanel(tracker, FULL_UI_READER)).toEqual(tracker);
  });
});

describe("quota.windows.v1", () => {
  const window = { key: "week", label: "Week", usedPct: 41.5, observedAt: 1000, resetAt: 2000 };
  const quota = {
    provider: "openai-codex",
    source: "pi",
    accountKey: "a".repeat(64),
    windows: [window],
  };
  const input = (q: unknown) => ({
    placement: "composer.tracker",
    title: "Codex",
    mobileFallback: "Week: 42% used",
    node: { t: "text", text: "Week 42%" },
    tracker: { count: "week 42%", quota: q },
  });
  const check = (q: unknown) => () => validateContribution("usage", input(q));

  it("validates readings with their own time and an opaque account", () => {
    expect(check(quota)().descriptor.tracker?.quota).toEqual(quota);
    const { accountKey: _unnamed, ...unnamed } = quota;
    expect(check(unnamed)).not.toThrow();
  });

  it("refuses names, guesses and more than it needs", () => {
    for (const bad of [
      { ...quota, accountKey: "me@example.com" },
      { ...quota, provider: "Open AI" },
      { ...quota, email: "me@example.com" },
      { ...quota, windows: [] },
      { ...quota, windows: Array(17).fill(window) },
      { ...quota, windows: [{ ...window, usedPct: 101 }] },
      { ...quota, windows: [{ ...window, observedAt: 1.5 }] },
      { ...quota, windows: [{ key: "week", label: "Week", usedPct: 1 }] },
    ])
      expect(check(bad)).toThrow();
  });

  it("never reaches a reader, and leaves the tracker as it was", () => {
    const { descriptor, node } = check(quota)();
    const p = panel(node, descriptor);
    const plain = { ...p, contribution: { ...descriptor, tracker: { count: "week 42%" } } };
    expect(projectPanel(p, FULL_UI_READER)).toEqual(plain);
    expect(withoutQuota(p)).toEqual(plain);
    expect(withoutQuota(plain)).toBe(plain);
  });
});

describe("adapter.ui.v6 composer.editor", () => {
  const input = (extra: object = {}, node: UINode = { t: "text", text: "Vim" }) => ({
    placement: "composer.editor",
    title: "Vim editing",
    node,
    mobileFallback: "Vim editing",
    editor: { mode: "vim" },
    ...extra,
  });

  it("needs an editor and text content", () => {
    expect(validateContribution("vim", input()).descriptor.editor).toEqual({ mode: "vim" });
    expect(() => validateContribution("vim", input({ editor: undefined }))).toThrow();
    expect(() => validateContribution("vim", input({ editor: { mode: "emacs" } }))).toThrow();
    expect(() =>
      validateContribution("vim", input({}, { t: "badge", text: "x" } as UINode)),
    ).toThrow();
  });

  it("is refused on other placements", () => {
    expect(() => validateContribution("vim", { ...input(), placement: "composer.pill" })).toThrow();
  });

  it("is removed for a reader without v6 and kept otherwise", () => {
    const editor = panel(
      { t: "text", text: "Vim" },
      { id: "vim", placement: "composer.editor", editor: { mode: "vim" } },
    );
    const old = { ...FULL_UI_READER, v6: false };
    expect(projectPanel(editor, old)).toMatchObject({ node: null, webRenderer: false });
    expect(projectPanel(editor, old).contribution).toBeUndefined();
    expect(projectPanel(editor, FULL_UI_READER)).toEqual(editor);
  });
});
