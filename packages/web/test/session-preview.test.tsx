// @vitest-environment happy-dom
import type { Host, Project, Workspace } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useNavState } from "../src/features/keymap/navState";
import { CommandPalette } from "../src/features/palette/CommandPalette";
import { usePalette } from "../src/features/palette/registry";
import { alias, SharedSessions } from "../src/features/palette/SharedSessions";
import {
  previewText,
  type SessionPreviewState,
  sessionResults,
} from "../src/features/palette/sessionPreview";
import { currentPresence, setViewing } from "../src/presence";
import { useSyncStore } from "../src/sync/store";
import { interaction, session } from "./fixtures";

const at = (m: number) => `2026-12-01T10:${String(m).padStart(2, "0")}:00.000Z`;
const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

function state(over: Partial<SessionPreviewState> = {}): SessionPreviewState {
  return {
    projects: { prj_1: { id: "prj_1", name: "Atlas" } as Project },
    workspaces: {
      wsp_1: { id: "wsp_1", projectId: "prj_1", branch: "login-retry" } as Workspace,
    },
    hosts: { hst_1: { id: "hst_1", name: "nuc" } as Host },
    attention: {},
    sessions: byId([
      session("idle_old", { title: "Old notes", lastActivityAt: at(1) }),
      session("idle_new", { title: "New notes", lastActivityAt: at(2) }),
      session("busy", { title: "Refactor", runtime: "running", lastActivityAt: at(3) }),
      session("read_me", {
        title: "Fix login",
        workspaceId: "wsp_1",
        unreadSince: at(4),
        lastAssistantText: "Done.\n\nThe retry now backs off.",
      }),
      session("broke", { title: "Deploy", runtime: "failed", unreadSince: at(5) }),
      session("ask_late", { title: "Ask late", runtime: "waiting_input" }),
      session("ask_early", { title: "Ask early", runtime: "waiting_input" }),
      session("gone", { title: "Archived", archivedAt: at(1) }),
      session("desk", { title: "Desk", role: "overseer" }),
    ]),
    interactions: byId([
      interaction("i1", { sessionId: "ask_late", createdAt: at(9), title: "Ship it?" }),
      interaction("i2", {
        sessionId: "ask_early",
        createdAt: at(8),
        title: "Which port?",
        kind: "question",
        presentation: { t: "text", text: "typed secret" },
      }),
    ]),
    ...over,
  };
}

describe("sessionResults", () => {
  it("puts the longest wait first, then the newest unread, working and idle", () => {
    expect(sessionResults(state(), "").map((r) => r.id)).toEqual([
      "ask_early",
      "ask_late",
      "broke",
      "read_me",
      "busy",
      "idle_new",
      "idle_old",
    ]);
  });

  it("matches words in any order across title, project, branch and host", () => {
    expect(sessionResults(state(), "NUC retry fix").map((r) => r.id)).toEqual(["read_me"]);
    expect(sessionResults(state(), "retry nowhere")).toEqual([]);
  });

  it("keeps a subagent's session with its parent's name", () => {
    const s = state();
    s.sessions.child = session("child", { title: "Scout", parentSessionId: "busy" });
    expect(sessionResults(s, "scout refactor")[0]).toMatchObject({
      id: "child",
      parent: "Refactor",
    });
  });
});

describe("previewText", () => {
  it("shows the oldest question over the last reply, and nothing of its form", () => {
    const s = state();
    const text = previewText(
      { ...s.sessions.ask_early!, lastAssistantText: "Working on it" },
      s.interactions,
    );
    expect(text).toBe("Question: Which port?");
  });

  it("shows the whole last reply, a failure, or says there is none", () => {
    const s = state();
    expect(previewText(s.sessions.read_me!, {})).toBe("Done.\n\nThe retry now backs off.");
    expect(previewText(session("x", { runtime: "failed", runtimeDetail: "No API key" }), {})).toBe(
      "No API key",
    );
    expect(previewText(session("x"), {})).toBe("No preview yet");
    expect(previewText(session("x", { lastAssistantText: "a".repeat(5000) }), {})).toHaveLength(
      1200,
    );
  });
});

let path = "";
function Where() {
  path = useLocation().pathname;
  return null;
}
const mount = () =>
  render(
    <MemoryRouter initialEntries={["/code/here"]}>
      <Where />
      <CommandPalette />
      <SharedSessions />
    </MemoryRouter>,
  );
const selected = () => screen.getByRole("option", { selected: true }).textContent;

describe("the session switcher", () => {
  beforeEach(() => {
    window.innerWidth = 1400;
    useSyncStore.setState(state() as never);
    useNavState.setState({ visits: {}, history: [], index: -1 });
    setViewing("here");
    usePalette.setState({ open: false, mode: "commands", sharing: false, providers: {} });
  });
  afterEach(cleanup);

  it("previews the first session and opens nothing while looking", () => {
    mount();
    act(() => usePalette.getState().openSessions());
    expect(selected()).toContain("Ask early");
    expect(screen.getByTestId("session-preview").textContent).toContain("Which port?");
    expect(document.body.textContent).not.toContain("typed secret");
    const input = screen.getByRole("combobox");
    for (let i = 0; i < 3; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByTestId("session-preview").textContent).toContain("retry now backs off");
    expect(path).toBe("/code/here");
    expect(currentPresence().viewing?.sessionId).toBe("here");
    expect(useNavState.getState()).toMatchObject({ visits: {}, history: [] });
    expect(useSyncStore.getState().sessions.read_me!.unreadSince).toBe(at(4));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(path).toBe("/code/read_me");
    expect(usePalette.getState()).toMatchObject({ open: false, mode: "commands" });
  });

  it("closes on Escape without going anywhere", () => {
    mount();
    act(() => usePalette.getState().openSessions());
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(path).toBe("/code/here");
  });

  it("follows its session as the list changes, and keeps its place when that one goes", () => {
    mount();
    act(() => usePalette.getState().openSessions());
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(selected()).toContain("Ask late");
    const { ask_early: _answered, ...rest } = useSyncStore.getState().sessions;
    act(() => useSyncStore.setState({ sessions: rest }));
    expect(selected()).toContain("Ask late");
    const { ask_late: _gone, ...left } = rest;
    act(() => useSyncStore.setState({ sessions: left }));
    expect(selected()).toContain("Deploy");
  });

  it("folds idle sessions until they are asked for, searched for or all there is", () => {
    mount();
    act(() => usePalette.getState().openSessions());
    expect(screen.queryByText("New notes")).toBeNull();
    fireEvent.click(screen.getByText("Show 2 idle"));
    expect(screen.getByText("New notes")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "nothing like it" } });
    expect(screen.getByText("No matches.")).toBeTruthy();
  });

  it("previews on a tap on a phone, and opens with Open", () => {
    window.innerWidth = 390;
    mount();
    act(() => usePalette.getState().openSessions());
    fireEvent.click(screen.getByText("Fix login"));
    expect(path).toBe("/code/here");
    const preview = screen.getByTestId("session-preview");
    expect(preview.textContent).toContain("retry now backs off");
    fireEvent.click(within(preview).getByRole("button", { name: "Open" }));
    expect(path).toBe("/code/read_me");
  });

  it("masks every name, in text and attributes, until Show names", () => {
    const { container } = mount();
    act(() => usePalette.getState().openSessions());
    fireEvent.click(screen.getByRole("button", { name: "Hide names" }));
    const html = screen.getByTestId("shared-sessions").outerHTML;
    for (const name of ["Atlas", "login", "nuc", "Ask early", "Which port", "Refactor", "ses_"])
      expect(html).not.toContain(name);
    expect(html).toContain(alias("session", "ask_early"));
    expect(html).toContain(alias("project", "prj_1"));
    expect(html).not.toContain("href");
    expect(html).not.toContain("title=");
    expect(container.inert).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show names" }));
    expect(screen.queryByTestId("shared-sessions")).toBeNull();
    expect(container.inert).toBeFalsy();
  });

  it("leaves the masked list on Escape and when the page goes away", () => {
    const { unmount } = mount();
    act(() => usePalette.getState().setSharing(true));
    fireEvent.keyDown(screen.getByTestId("shared-sessions"), { key: "Escape" });
    expect(usePalette.getState().sharing).toBe(false);
    act(() => usePalette.getState().setSharing(true));
    unmount();
    expect(usePalette.getState().sharing).toBe(false);
  });

  it("gives one thing one name", () => {
    expect(alias("host", "a")).toBe(alias("host", "a"));
    expect(alias("host", "a")).not.toBe(alias("host", "b"));
    expect(alias("host", "a")).toMatch(/^Host [0-9a-z]{6}$/);
  });
});
