// @vitest-environment happy-dom
import type { TranscriptItem } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  files: vi.fn(),
  paths: vi.fn(),
  tools: vi.fn(),
  search: vi.fn(),
  commands: vi.fn(),
}));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));
vi.mock("../src/features/code/fileDrafts", () => ({
  useRecentFiles: () => [],
  useDrafts: () => [],
  hasUnsavedFailure: () => false,
  rememberFile: async () => {},
}));

import type { WorkspaceDiff } from "../src/features/code/Changes";
import { CodeContext } from "../src/features/code/context";
import { FilesTab } from "../src/features/code/Files";
import type { SessionContext } from "../src/features/code/hooks";
import type { SessionActions } from "../src/features/code/SessionActions";
import { ToolsView } from "../src/features/code/Tools";
import { Transcript } from "../src/features/code/Transcript";
import {
  clearViewState,
  keepViewState,
  readViewState,
  VIEW_STATE_SESSIONS,
} from "../src/features/code/viewState";
import { emptyTranscript, type TranscriptState } from "../src/sync/reduce";
import { useSyncStore } from "../src/sync/store";
import { interaction, session } from "./fixtures";

const id = "ses_1";
const at = "2026-01-01T00:00:00Z";
const ROW = 100;
const VIEW = 300;

const message = (n: number): TranscriptItem => ({
  id: `m${n}`,
  sessionId: id,
  at,
  order: n,
  kind: "user",
  data: { text: `message ${n}` },
});
const messages = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => message(from + i));
const setTranscript = (items: TranscriptItem[], patch: Partial<TranscriptState> = {}) =>
  useSyncStore.setState({
    transcripts: { [id]: { ...emptyTranscript(), loaded: true, items, ...patch } },
  });

const scroller = () => screen.getByTestId("transcript");
const rows = () => [...scroller().querySelectorAll<HTMLElement>("[data-transcript-entry]")];
/** The first row in view and how far it sits from the top. */
const inView = () => {
  const row = rows().find((r) => r.getBoundingClientRect().bottom > 0)!;
  return [row.textContent?.match(/message \d+/)?.[0], row.getBoundingClientRect().top];
};
const scrollTo = (top: number) => {
  scroller().scrollTop = top;
  fireEvent.scroll(scroller());
};
const atBottom = () => scroller().scrollTop >= scroller().scrollHeight - VIEW;

const view = (key: string, interaction: string | null = null) => (
  <MemoryRouter initialEntries={[{ pathname: `/code/${id}`, key }]}>
    <CodeContext.Provider value={{ mobile: false }}>
      <Transcript sessionId={id} interactionReadOnly={null} focusInteractionId={interaction} />
    </CodeContext.Provider>
  </MemoryRouter>
);
const mount = (key = "here") => render(view(key));

beforeEach(() => {
  clearViewState();
  // Settings and the like are read over the network: nothing answers here.
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  // Rows of one height in a short scroller: enough geometry to say what is on screen.
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === "transcript" ? VIEW : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelectorAll("[data-transcript-entry]").length * ROW;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const own = this.closest<HTMLElement>("[data-transcript-entry]");
    if (!own) return { top: 0, bottom: VIEW, height: VIEW } as DOMRect;
    const box = own.closest<HTMLElement>('[data-testid="transcript"]')!;
    const index = [...box.querySelectorAll("[data-transcript-entry]")].indexOf(own);
    const top = index * ROW - box.scrollTop;
    return { top, bottom: top + ROW, height: ROW } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  useSyncStore.setState({ transcripts: {}, streaming: {}, interactions: {}, sessions: {} });
});

describe("the reading position over a new mount", () => {
  it("returns to the row by its key, whatever arrived around it", () => {
    setTranscript(messages(10, 30));
    const first = mount();
    scrollTo(540);
    expect(inView()).toEqual(["message 15", -40]);
    first.unmount();

    act(() => setTranscript(messages(1, 35)));
    mount();
    expect(inView()).toEqual(["message 15", -40]);
    expect(screen.getByTestId("jump-count").textContent).toBe("5");
  });

  it("keeps following the bottom when the reader was there", () => {
    setTranscript(messages(1, 20));
    const first = mount();
    scrollTo(500);
    scrollTo(20 * ROW - VIEW);
    first.unmount();

    act(() => setTranscript(messages(1, 25)));
    mount();
    expect(atBottom()).toBe(true);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("forgets the place once the reader jumps to the latest", () => {
    setTranscript(messages(1, 20));
    mount();
    scrollTo(500);
    fireEvent.click(screen.getByTestId("jump-to-latest"));
    expect(readViewState(id).place).toBeUndefined();
  });

  it("loads the older page that holds the row", () => {
    setTranscript(messages(1, 20));
    const first = mount();
    scrollTo(500);
    first.unmount();

    const loadOlderTranscript = vi.fn(async () => {});
    const real = useSyncStore.getState().loadOlderTranscript;
    useSyncStore.setState({ loadOlderTranscript });
    setTranscript(messages(15, 20), { hasMore: true });
    mount();
    expect(loadOlderTranscript).toHaveBeenCalledWith(id);
    act(() => setTranscript(messages(1, 20)));
    expect(inView()).toEqual(["message 6", 0]);
    useSyncStore.setState({ loadOlderTranscript: real });
  });

  it("is forgotten on sign-out", () => {
    useSyncStore.setState({ sessions: { [id]: session(id) }, hydrated: true });
    setTranscript(messages(1, 20));
    const first = mount();
    scrollTo(500);
    expect(readViewState(id).place).toBeDefined();
    act(() => useSyncStore.getState().reset());
    expect(readViewState(id)).toEqual({});
    first.unmount();

    setTranscript(messages(1, 20));
    mount();
    expect(atBottom()).toBe(true);
  });

  it("scrolls a deep link once per arrival, then keeps the reader's place", () => {
    const ask: TranscriptItem = {
      id: "ask",
      sessionId: id,
      at,
      order: 3,
      kind: "interaction",
      data: { interactionId: "int_1" },
    } as TranscriptItem;
    useSyncStore.setState({
      interactions: { int_1: interaction("int_1", { sessionId: id, state: "answered" }) },
    });
    setTranscript([...messages(1, 2), ask, ...messages(4, 20)]);
    const scrolled = vi.fn();
    HTMLElement.prototype.scrollTo = function (this: HTMLElement) {
      scrolled();
    };

    const first = render(view("push", "int_1"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    scrollTo(900);
    first.unmount();

    const second = render(view("push", "int_1"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(inView()).toEqual(["message 10", 0]);
    second.unmount();

    render(view("tapped-again", "int_1"));
    expect(scrolled).toHaveBeenCalledTimes(2);
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });
});

const own = session(id, { workspaceId: "wsp_1" });
const ctx = {
  session: own,
  link: "connected",
  hostName: "nuc",
  adapters: [],
  workspace: {
    id: "wsp_1",
    hostId: "hst_1",
    path: "/r",
    branch: "main",
    updatedAt: at,
  },
} as unknown as SessionContext;
const diff = { result: null, parsed: new Map(), refresh: () => {} } as unknown as WorkspaceDiff;
const files = (reveal?: { dir: string; nonce: number }) => (
  <CodeContext.Provider value={{ mobile: false }}>
    <FilesTab ctx={ctx} diff={diff} {...(reveal ? { reveal } : {})} />
  </CodeContext.Provider>
);
const field = (name: string) => screen.getByRole("searchbox", { name }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

describe("searches over a new mount", () => {
  beforeEach(() => {
    api.files.mockResolvedValue([]);
    api.paths.mockResolvedValue({ paths: ["src/retry.ts"], truncated: false });
    api.tools.mockResolvedValue({ search: true, edit: true, actions: true });
    api.commands.mockResolvedValue({ commands: [] });
  });

  it("keeps the Tools search for the same session only", () => {
    const tools = (sessionId: string) => (
      <MemoryRouter>
        <CodeContext.Provider value={{ mobile: false }}>
          <ToolsView
            ctx={{ ...ctx, session: { ...own, id: sessionId } } as SessionContext}
            actions={{ openInfo: () => {} } as unknown as SessionActions}
            tabs={[]}
            visible={false}
            commands={{ terminal: null, tree: null, compose: () => {} }}
          />
        </CodeContext.Provider>
      </MemoryRouter>
    );
    const first = render(tools(id));
    type("Search tools", "info");
    first.unmount();

    const second = render(tools(id));
    expect(field("Search tools").value).toBe("info");
    second.rerender(tools("ses_2"));
    expect(field("Search tools").value).toBe("");
    second.rerender(tools(id));
    expect(field("Search tools").value).toBe("info");
  });

  it("restores open directories and contents search when rotation changes shells", async () => {
    api.files.mockImplementation(async (_id, dir) =>
      dir === "" ? [{ name: "src", kind: "dir" }] : [{ name: "wide.ts", kind: "file" }],
    );
    api.search.mockResolvedValue({ lines: [], truncated: false });
    const first = render(files());
    fireEvent.click(await screen.findByText("src"));
    await screen.findByText("wide.ts");
    fireEvent.click(screen.getByRole("radio", { name: "Contents" }));
    type("Search file contents", "Result");
    fireEvent.click(screen.getByRole("button", { name: "Match case" }));
    first.unmount();
    render(files());
    expect(field("Search file contents").value).toBe("Result");
    expect(screen.getByRole("button", { name: "Match case" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Name" }));
    await screen.findByText("wide.ts");
  });

  it("keeps the Files filter, toggle and kind of search", async () => {
    const first = render(files());
    type("Filter files", "retry");
    fireEvent.click(screen.getByRole("button", { name: "Changed files only" }));
    fireEvent.click(screen.getByRole("radio", { name: "Contents" }));
    first.unmount();

    await act(async () => {
      render(files());
    });
    expect(field("Filter files").value).toBe("retry");
    expect(
      screen.getByRole("button", { name: "Changed files only" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("radio", { name: "Contents" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("clears the search for a new breadcrumb request, not for one it already opened", async () => {
    const reveal = { dir: "src", nonce: 1 };
    const first = render(files());
    type("Filter files", "old");
    first.rerender(files(reveal));
    expect(field("Filter files").value).toBe("");
    type("Filter files", "since");
    first.unmount();

    await act(async () => {
      render(files(reveal));
    });
    expect(field("Filter files").value).toBe("since");
  });

  it("holds a bounded number of sessions, the longest unused going first", () => {
    for (let i = 0; i < VIEW_STATE_SESSIONS; i++) keepViewState(`s${i}`, { tools: "q" });
    keepViewState("s0", { tools: "still used" });
    keepViewState("one-more", { tools: "x".repeat(10_000) });
    expect(readViewState("s0").tools).toBe("still used");
    expect(readViewState("s1")).toEqual({});
    expect(readViewState("one-more").tools).toHaveLength(500);
  });
});
