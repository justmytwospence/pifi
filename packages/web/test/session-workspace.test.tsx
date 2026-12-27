// @vitest-environment happy-dom
import type { Host, Workspace } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const layout = vi.hoisted(() => ({ bp: "desktop", listeners: new Set<() => void>() }));
vi.mock("../src/app/useBreakpoint", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useBreakpoint: () =>
      useSyncExternalStore(
        (cb) => {
          layout.listeners.add(cb);
          return () => layout.listeners.delete(cb);
        },
        () => layout.bp,
      ),
    useShortViewport: () => false,
    useCoarsePointer: () => false,
  };
});
const api = vi.hoisted(() => ({
  files: vi.fn(),
  paths: vi.fn(),
  tools: vi.fn(),
  file: vi.fn(),
  diff: vi.fn(),
  commits: vi.fn(),
  commands: vi.fn(),
  pr: vi.fn(),
  refreshPr: vi.fn(),
  prompt: vi.fn(),
}));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));
vi.mock("../src/features/code/fileDrafts", async (original) => ({
  ...(await original<typeof import("../src/features/code/fileDrafts")>()),
  useRecentFiles: () => [],
  useDrafts: () => [],
  hasUnsavedFailure: () => false,
  rememberFile: async () => {},
}));
vi.mock("../src/features/code/Transcript", () => ({
  Transcript: ({ active }: { active: boolean }) => (
    <div data-testid="transcript" data-active={active} />
  ),
}));
vi.mock("../src/features/code/TerminalView", () => ({
  TerminalView: () => <div data-testid="terminal" />,
}));
const composers = vi.hoisted(() => ({ mounted: 0 }));
vi.mock("../src/features/code/Composer", () => ({
  Composer: ({ onReviewTerminal }: { onReviewTerminal?: () => void }) => {
    const [text, setText] = useState(() => {
      composers.mounted++;
      return "";
    });
    return (
      <div>
        <textarea
          aria-label="Message"
          data-keyboard-composer
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {onReviewTerminal && (
          <button type="button" onClick={onReviewTerminal}>
            Review command
          </button>
        )}
      </div>
    );
  },
}));

import { useDocuments } from "../src/features/code/documents";
import type { SessionContext } from "../src/features/code/hooks";
import type { SessionActions } from "../src/features/code/SessionActions";
import { SessionWorkspace } from "../src/features/code/SessionView";
import { setSessionSurface } from "../src/features/code/surface";
import { useWorkspaceStore } from "../src/features/code/useWorkspace";
import { syncStore } from "../src/sync/store";
import { session } from "./fixtures";

const id = "ses_1";
const own = session(id, { title: "Retry the upload", workspaceId: "wsp_1", terminal: true });
const host = {
  id: "hst_1",
  name: "nuc",
  connectivity: "connected",
  capabilities: { terminal: true, sessionControls: true, unsupported: [] },
} as unknown as Host;
const ctx = {
  session: own,
  host,
  hostName: "nuc",
  link: "connected",
  project: { id: "prj_1", name: "pifi" },
  workspace: {
    id: "wsp_1",
    hostId: "hst_1",
    path: "/r",
    branch: "retry",
    updatedAt: "2026-12-01T10:00:00.000Z",
    git: { changedFiles: 2, dirty: true, ahead: 0, behind: 0 },
  } as unknown as Workspace,
  run: null,
  task: undefined,
  control: "none",
  adapters: [],
} as unknown as SessionContext;
const actions = {
  busy: {},
  canStop: false,
  openInfo: vi.fn(),
  dialogs: null,
} as unknown as SessionActions;

let at: ReturnType<typeof useLocation>;
function Page({ tab }: { tab?: boolean }) {
  at = useLocation();
  const params = new URLSearchParams(at.search);
  return (
    <SessionWorkspace
      ctx={ctx}
      actions={actions}
      focusInteractionId={params.get("interaction")}
      tabRequest={tab && params.get("tab") ? { tab: "changes", key: "k" } : null}
    />
  );
}
function show(path = `/code/${id}`, tab = false) {
  const router = createMemoryRouter(
    [
      { path: "/code", element: <p>The list</p> },
      { path: "/code/:sessionId", element: <Page tab={tab} /> },
    ],
    { initialEntries: ["/code", path], initialIndex: 1 },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}
const resize = (bp: string, width: number) =>
  act(() => {
    layout.bp = bp;
    size = width;
    for (const cb of layout.listeners) cb();
    for (const o of observers) o();
  });
let size = 1100;
const observers = new Set<() => void>();
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const reader = () => screen.queryByTestId("session-reader");
const conversationShown = () => screen.getByTestId("transcript").dataset.active === "true";

beforeEach(() => {
  layout.bp = "desktop";
  size = 1100;
  composers.mounted = 0;
  localStorage.clear();
  setSessionSurface(id, "chat");
  useWorkspaceStore.getState().clear();
  useDocuments.getState().clear();
  syncStore.setState({ sessions: { [id]: own }, hosts: { hst_1: host } });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => size,
  });
  // Families and the like are read over the network: nothing answers here.
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      run: () => void;
      constructor(cb: (e: { contentRect: { width: number } }[]) => void) {
        this.run = () => cb([{ contentRect: { width: size } }]);
      }
      observe() {
        observers.add(this.run);
      }
      disconnect() {
        observers.delete(this.run);
      }
    },
  );
  api.files.mockResolvedValue([{ name: "a.ts", path: "a.ts", kind: "file", size: 3 }]);
  api.paths.mockResolvedValue({ paths: ["a.ts"], truncated: false });
  api.tools.mockResolvedValue({ search: true, edit: true, actions: true });
  api.file.mockResolvedValue({
    text: "one\n",
    binary: false,
    truncated: false,
    size: 4,
    base64: null,
  });
  api.diff.mockResolvedValue({
    base: "main",
    files: [{ path: "a.ts", status: "modified", added: 1, deleted: 1 }],
    patch: "",
  });
  api.commits.mockResolvedValue({ base: "main", commits: [], uncommitted: 0, truncated: false });
  api.commands.mockResolvedValue({
    commands: [{ name: "handoff", description: "Hand off", source: "extension" }],
  });
  api.pr.mockResolvedValue({ snapshot: null, github: { available: false } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
});

describe("one session at every width", () => {
  it("opens on the conversation alone, says where it runs once, and reads nothing", () => {
    show();
    expect(reader()).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Retry the upload");
    expect(screen.getByTestId("session-meta").textContent).toContain("pifi · retry · nuc");
    expect(screen.getAllByText(/retry · nuc/)).toHaveLength(1);
    expect(api.diff).not.toHaveBeenCalled();
    expect(api.files).not.toHaveBeenCalled();
    expect(api.commands).not.toHaveBeenCalled();
    expect(api.refreshPr).not.toHaveBeenCalled();
  });

  it("keeps the one message box and what is read through every change of width", async () => {
    show();
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "half a thought" } });
    fireEvent.click(button("Changes, 2 files"));
    await screen.findByText("a.ts");
    expect(screen.getByRole("complementary", { name: "Tools" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    resize("compact", 700);
    expect(within(screen.getByRole("dialog")).getByText("a.ts")).toBeTruthy();
    resize("mobile", 390);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Changes");
    expect(conversationShown()).toBe(false);
    resize("desktop", 1100);
    expect(
      within(screen.getByRole("complementary", { name: "Tools" })).getByText("a.ts"),
    ).toBeTruthy();

    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("half a thought");
    expect(composers.mounted).toBe(1);
    expect(screen.getAllByTestId("transcript")).toHaveLength(1);
  });

  it("opens Files and Changes together, in one order, and closes only the one pressed", async () => {
    show();
    fireEvent.click(button("Tools"));
    const tools = () => screen.getByRole("complementary", { name: "Tools" });
    const panels = () =>
      [...tools().querySelectorAll<HTMLElement>("[data-panel]")]
        .filter((p) => !p.hidden)
        .map((p) => p.dataset.panel);
    fireEvent.click(await within(tools()).findByRole("button", { name: /^Files/ }));
    fireEvent.click(within(tools()).getByRole("button", { name: /^Changes/ }));
    expect(panels()).toEqual(["changes", "files"]);
    const files = within(tools()).getByRole("button", { name: /^Files/ });
    expect(files.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByRole("treeitem")).toBeTruthy();
    // A search leaves out what it does not find, and asking for a view ends it.
    fireEvent.change(within(tools()).getByRole("searchbox", { name: "Search tools" }), {
      target: { value: "commits" },
    });
    expect(panels()).toEqual([]);
    fireEvent.click(button("Changes, 2 files"));
    expect(panels()).toEqual(["changes", "files"]);
    fireEvent.click(within(tools()).getByRole("button", { name: /^Changes/ }));
    expect(panels()).toEqual(["files"]);
    expect(conversationShown()).toBe(true);
    // Closed and opened again: as it was left.
    fireEvent.click(button("Close sidebar"));
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(button("Tools"));
    expect(panels()).toEqual(["files"]);
  });

  it("keeps the sidebar beside a file that is read, the chat one tab away", async () => {
    show();
    fireEvent.click(button("Tools"));
    fireEvent.click(await screen.findByRole("button", { name: /^Files/ }));
    fireEvent.click(await screen.findByRole("treeitem"));
    await screen.findByTestId("document-view");
    expect(screen.getByRole("treeitem")).toBeTruthy();
    expect(conversationShown()).toBe(false);
    // Another view opens without putting the file away.
    fireEvent.click(button("Changes, 2 files"));
    expect(screen.getByRole("tab", { name: /a\.ts/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(conversationShown()).toBe(true);
    expect(screen.getByRole("treeitem")).toBeTruthy();
  });

  it("reads a diff beside the list and returns to the conversation", async () => {
    show();
    fireEvent.click(button("Changes, 2 files"));
    fireEvent.click((await screen.findByText("a.ts")).closest("button")!);
    expect(screen.getByRole("tab", { name: /a\.ts/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(button(/^Close a\.ts/));
    expect(screen.getByRole("complementary", { name: "Tools" })).toBeTruthy();
    fireEvent.click(button("Close sidebar"));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(reader()).toBeNull();
  });

  it("puts a document in the conversation's place where both do not fit, chat one tab away", async () => {
    show();
    resize("compact", 700);
    act(() => useDocuments.getState().open(id, { kind: "file", path: "a.ts" }));
    expect(conversationShown()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    expect(conversationShown()).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: /a\.ts/ }));
    expect(conversationShown()).toBe(false);
  });

  it("attaches the terminal only while it is in front, and keeps the message", () => {
    show();
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "kept" } });
    fireEvent.click(button("Review command"));
    expect(screen.getByTestId("terminal")).toBeTruthy();
    expect(conversationShown()).toBe(false);
    fireEvent.click(button("Back to chat"));
    expect(screen.queryByTestId("terminal")).toBeNull();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("kept");
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    layout.bp = "mobile";
    size = 390;
  });

  it("goes back a step at a time, then to the list", async () => {
    const { router } = show();
    fireEvent.click(button("Tools"));
    fireEvent.click(await screen.findByRole("button", { name: /^Files/ }));
    fireEvent.click(await screen.findByRole("treeitem"));
    await screen.findByTestId("document-view");
    const title = () => screen.getByRole("heading", { level: 1 }).textContent;
    expect(title()).toBe("a.ts");
    // The system's Back, not the page's.
    await act(() => router.navigate(-1));
    expect(title()).toBe("Files");
    await act(() => router.navigate(-1));
    expect(title()).toBe("Tools");
    await act(() => router.navigate(-1));
    expect(title()).toBe("Retry the upload");
    expect(conversationShown()).toBe(true);
    await act(() => router.navigate(-1));
    expect(screen.getByText("The list")).toBeTruthy();
  });

  it("keeps Tools on an open view, to move to the next one", async () => {
    show();
    fireEvent.click(button("Changes, 2 files"));
    fireEvent.click(button("Tools"));
    const title = () => screen.getByRole("heading", { level: 1 }).textContent;
    await waitFor(() => expect(title()).toBe("Tools"));
    // The list itself does not offer to open the list.
    expect(screen.queryByRole("button", { name: "Tools" })).toBeNull();
  });

  it("leaves no entry behind when the page's own Back closes the reader", async () => {
    const { router } = show();
    fireEvent.click(button("Changes, 2 files"));
    fireEvent.click(button("Back to chat"));
    await waitFor(() => expect(conversationShown()).toBe(true));
    await waitFor(() => expect(at.state).toBeNull());
    await act(() => router.navigate(-1));
    expect(screen.getByText("The list")).toBeTruthy();
  });

  it("opens a linked tab once; closing it drops the tab from the address", async () => {
    show(`/code/${id}?tab=changes`, true);
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Changes"),
    );
    fireEvent.click(button("Back to chat"));
    await waitFor(() => expect(at.search).toBe(""));
    expect(conversationShown()).toBe(true);
  });

  it("starts on the conversation, not on what was read last time", () => {
    act(() =>
      useWorkspaceStore
        .getState()
        .dispatch(id, { type: "open", focus: { kind: "inspector", tab: "files" } }),
    );
    setSessionSurface(id, "terminal");
    show();
    expect(conversationShown()).toBe(true);
    expect(at.state).toBeNull();
    expect(screen.queryByTestId("terminal")).toBeNull();
  });
});

describe("a link to a request", () => {
  it("comes before a remembered view, document and terminal", () => {
    setSessionSurface(id, "terminal");
    useDocuments.getState().open(id, { kind: "file", path: "a.ts" }, true);
    show(`/code/${id}?interaction=int_1`);
    expect(reader()).toBeNull();
    expect(conversationShown()).toBe(true);
    // The file is still open, only put away.
    expect(useDocuments.getState().sessions[id]!.docs).toHaveLength(1);
  });
});

describe("Tools", () => {
  it("lists what the session has, finds it by other words, and runs a registered command", async () => {
    api.prompt.mockResolvedValue({ result: null });
    show();
    fireEvent.click(button("Tools"));
    const list = screen.getByTestId("tools");
    expect(await within(list).findByRole("button", { name: /\/handoff/ })).toBeTruthy();
    expect(within(list).getByRole("region", { name: "Project" }).textContent).toContain("Changes");
    expect(within(list).queryByRole("button", { name: /^PR/ })).toBeNull();
    expect(within(list).queryByRole("button", { name: /^MCP/ })).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search tools" });
    fireEvent.change(search, { target: { value: "working directory" } });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Details"]);
    fireEvent.change(search, { target: { value: "hand" } });
    fireEvent.click(within(list).getByRole("button", { name: /\/handoff/ }));
    await waitFor(() =>
      expect(api.prompt).toHaveBeenCalledWith(id, { text: "/handoff", mode: "prompt" }),
    );
  });
});
