// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  files: vi.fn(),
  paths: vi.fn(),
  tools: vi.fn(),
  search: vi.fn(),
  file: vi.fn(),
  diff: vi.fn(),
}));
const recent = vi.hoisted(() => ({ paths: [] as string[], remember: vi.fn(async () => {}) }));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));
vi.mock("../src/features/code/fileDrafts", () => ({
  useRecentFiles: () => recent.paths,
  useDrafts: () => [],
  hasUnsavedFailure: () => false,
  rememberFile: recent.remember,
}));

import { CodeView, MAX_NUMBERED_LINES } from "../src/components/intent/CodeView";
import type { WorkspaceDiff } from "../src/features/code/Changes";
import { CodeContext } from "../src/features/code/context";
import { useDocuments } from "../src/features/code/documents";
import { FilesTab } from "../src/features/code/Files";
import type { SessionContext } from "../src/features/code/hooks";
import { SessionReader } from "../src/features/code/SessionReader";
import { stepWorkspace, useWorkspace, useWorkspaceStore } from "../src/features/code/useWorkspace";
import { clearViewState } from "../src/features/code/viewState";
import { ApiClientError } from "../src/sync/api";
import { session } from "./fixtures";

const ctx = {
  session: session("ses_1", { workspaceId: "wsp_1" }),
  link: "connected",
  hostName: "nuc",
  workspace: {
    id: "wsp_1",
    hostId: "hst_1",
    path: "/r",
    branch: "main",
    updatedAt: "2026-12-01T10:00:00.000Z",
  },
} as unknown as SessionContext;
const diff = { result: null, parsed: new Map(), refresh: () => {} } as unknown as WorkspaceDiff;
const hit = (path: string, line: number, text = "const retry = 1") => ({
  path,
  line,
  text,
  ranges: [[6, 11]],
});

const open = vi.fn();
const tab = () =>
  render(
    <CodeContext.Provider value={{ mobile: false, openDocument: open }}>
      <FilesTab ctx={ctx} diff={diff} />
    </CodeContext.Provider>,
  );
const name = () => screen.getByRole("searchbox", { name: "Filter files" });
const contents = async (query: string) => {
  fireEvent.click(screen.getByRole("radio", { name: "Contents" }));
  const field = screen.getByRole("searchbox", { name: "Search file contents" });
  await waitFor(() => expect(api.tools).toHaveBeenCalled());
  await act(async () => {});
  fireEvent.change(field, { target: { value: query } });
};

beforeEach(() => {
  vi.clearAllMocks();
  recent.paths = [];
  api.files.mockResolvedValue([{ name: "src", path: "src", kind: "dir", size: null }]);
  api.paths.mockResolvedValue({
    paths: ["src/retry.ts", "src/login.ts", "README.md"],
    truncated: false,
  });
  api.tools.mockResolvedValue({ search: true, edit: true, actions: true });
  api.diff.mockResolvedValue({ base: "main", files: [], patch: "" });
  api.file.mockResolvedValue({
    text: "one\ntwo\nthree\n",
    binary: false,
    truncated: false,
    size: 14,
    base64: null,
  });
  useDocuments.getState().clear();
  useWorkspaceStore.getState().clear();
  clearViewState();
});
afterEach(cleanup);

describe("listing folders", () => {
  it("never puts an earlier read over a later one", async () => {
    const answers: ((v: unknown) => void)[] = [];
    api.files.mockImplementation(() => new Promise((r) => answers.push(r)));
    const entry = (name: string) => [{ name, path: name, kind: "file", size: null }];
    const { rerender } = tab();
    const elsewhere = { ...ctx, workspace: { ...ctx.workspace!, id: "wsp_2" } };
    rerender(
      <CodeContext.Provider value={{ mobile: false, openDocument: open }}>
        <FilesTab ctx={elsewhere} diff={diff} />
      </CodeContext.Provider>,
    );
    await act(async () => answers[1]!(entry("second.ts")));
    await act(async () => answers[0]!(entry("first.ts")));
    expect(screen.getByRole("treeitem").textContent).toContain("second.ts");
  });
});

describe("finding a file by name", () => {
  it("matches words in any order and opens at the line on Enter", async () => {
    tab();
    fireEvent.change(name(), { target: { value: "retry src:12" } });
    await screen.findByRole("treeitem");
    fireEvent.keyDown(name(), { key: "Enter" });
    expect(open).toHaveBeenCalledWith(
      { kind: "file", path: "src/retry.ts", line: 12 },
      { pin: true },
    );
    fireEvent.click(screen.getByRole("treeitem"));
    expect(open).toHaveBeenLastCalledWith({ kind: "file", path: "src/retry.ts", line: 12 }, {});
  });

  it("offers the files opened last while the empty field has the focus, without gone ones", async () => {
    recent.paths = ["src/login.ts", "src/deleted.ts"];
    tab();
    expect(screen.queryByRole("region", { name: "Recent files" })).toBeNull();
    fireEvent.focus(name());
    const list = await screen.findByRole("region", { name: "Recent files" });
    await waitFor(() => expect(within(list).queryByText("src/deleted.ts")).toBeNull());
    fireEvent.click(within(list).getByText("src/login.ts"));
    expect(open).toHaveBeenCalledWith({ kind: "file", path: "src/login.ts" }, {});
    fireEvent.change(name(), { target: { value: "x" } });
    expect(screen.queryByRole("region", { name: "Recent files" })).toBeNull();
  });
});

describe("searching contents", () => {
  it("groups the lines by file and opens one where it is", async () => {
    api.search.mockResolvedValue({
      lines: [hit("a.ts", 3), hit("a.ts", 9), hit("b.ts", 1)],
      truncated: true,
    });
    tab();
    await contents("retry");
    expect((await screen.findByText(/3 lines in 2 files/)).textContent).toContain("There are more");
    fireEvent.click(screen.getByRole("button", { name: "Line 9: const retry = 1" }));
    expect(open).toHaveBeenCalledWith({ kind: "file", path: "a.ts", line: 9 }, { pin: false });
  });

  it("never shows an older query's answer", async () => {
    const answers: ((v: unknown) => void)[] = [];
    api.search.mockImplementation(() => new Promise((r) => answers.push(r)));
    tab();
    await contents("old");
    await waitFor(() => expect(answers).toHaveLength(1));
    const signal = api.search.mock.calls[0]![2] as AbortSignal;
    fireEvent.change(screen.getByRole("searchbox", { name: "Search file contents" }), {
      target: { value: "new" },
    });
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]!({ lines: [hit("new.ts", 1)], truncated: false }));
    await act(async () => answers[0]!({ lines: [hit("old.ts", 1)], truncated: false }));
    expect(screen.getByText("new.ts")).toBeTruthy();
    expect(screen.queryByText("old.ts")).toBeNull();
  });

  it("says when nothing matches, when the host is busy, and tries again", async () => {
    api.search.mockRejectedValueOnce(new ApiClientError("rate_limited", "Too many searches", 429));
    api.search.mockResolvedValue({ lines: [], truncated: false });
    tab();
    await contents("retry");
    expect(await screen.findByText("This host is busy with other searches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No matches")).toBeTruthy();
  });

  it("asks an older host nothing", async () => {
    api.tools.mockRejectedValue(new Error("404"));
    tab();
    await contents("retry");
    expect(await screen.findByText("Not available on this host")).toBeTruthy();
    expect(api.search).not.toHaveBeenCalled();
  });

  it("keeps the query while the other tab is looked at", async () => {
    api.search.mockResolvedValue({ lines: [hit("a.ts", 3)], truncated: false });
    tab();
    await contents("retry");
    await screen.findByText("a.ts");
    fireEvent.click(screen.getByRole("radio", { name: "Name" }));
    fireEvent.click(screen.getByRole("radio", { name: "Contents" }));
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(api.search).toHaveBeenCalledTimes(1);
  });
});

describe("CodeView with a line to show", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
  const view = (text: string, target: { line: number; n: number }) => (
    <CodeView text={text} lang={null} wrap={false} lineNumbers target={target} />
  );
  const marked = () => document.querySelector("[aria-current=location]")?.textContent;

  it("marks it, scrolls to it each time it is asked for, and stays inside the file", () => {
    const scrolled: (string | null)[] = [];
    const into = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    into.mockImplementation(function (this: HTMLElement) {
      scrolled.push(this.getAttribute("data-line"));
    });
    const { rerender } = render(view(lines(50), { line: 20, n: 1 }));
    expect(marked()).toContain("line 20");
    rerender(view(lines(50), { line: 20, n: 2 }));
    rerender(view(lines(50), { line: 900, n: 3 }));
    expect(marked()).toContain("line 50");
    expect(scrolled).toEqual(["20", "20", "50"]);
    into.mockRestore();
  });

  it("shows the surroundings in a very long file, then all of it", () => {
    render(view(lines(MAX_NUMBERED_LINES + 10), { line: 10_000, n: 1 }));
    expect(marked()).toContain("line 10000");
    expect(document.querySelectorAll("[data-line]")).toHaveLength(401);
    expect(screen.getByText("Lines 9800 to 10200 of 20010")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show whole file" }));
    expect(document.querySelectorAll("[data-line]")).toHaveLength(0);
    expect(screen.getByLabelText("File contents").textContent).toContain("line 20010");
  });
});

/** The list and an open file in the reader's one place, as SessionWorkspace holds them. */
function Page() {
  const workspace = useWorkspace("ses_1", ["files"], null, { kind: "inspector", tab: "files" });
  return (
    <CodeContext.Provider
      value={{
        mobile: true,
        openDocument: (ref) => useDocuments.getState().open("ses_1", ref),
      }}
    >
      <div hidden={workspace.state.focus.kind === "document"}>
        <FilesTab ctx={ctx} diff={diff} />
      </div>
      <SessionReader
        ctx={ctx}
        frame="page"
        focus={workspace.state.focus}
        surface="chat"
        diff={diff}
        history={{
          canBack: workspace.canBack,
          canForward: workspace.canForward,
          onBack: workspace.back,
          onForward: workspace.forward,
        }}
        setStepsTarget={() => {}}
      />
    </CodeContext.Provider>
  );
}

describe("a phone's Files page", () => {
  it("shows a file in the list's place and comes back to the same search", async () => {
    api.search.mockResolvedValue({ lines: [hit("a.ts", 2)], truncated: false });
    render(<Page />);
    await contents("retry");
    fireEvent.click(await screen.findByRole("button", { name: /^Line 2/ }));
    const viewer = await screen.findByTestId("document-view");
    await waitFor(() => expect(viewer.textContent).toContain("two"));
    expect(document.querySelector("[aria-current=location]")?.textContent).toContain("two");
    expect(recent.remember).toHaveBeenCalledWith({
      hostId: "hst_1",
      workspaceId: "wsp_1",
      path: "a.ts",
    });
    expect(screen.queryByRole("button", { name: "Maximize viewer" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    expect(useDocuments.getState().sessions.ses_1!.active).toBeNull();
    const field = screen.getByRole("searchbox", { name: "Search file contents" });
    expect((field as HTMLInputElement).value).toBe("retry");
    act(() => void stepWorkspace("ses_1", "back"));
    expect(useDocuments.getState().sessions.ses_1!.active).toBe("file:a.ts");
  });
});
