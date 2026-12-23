// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  file: vi.fn(),
  writeFile: vi.fn(),
  tools: vi.fn(),
}));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));

import { useAuth } from "../src/app/auth";
import type { WorkspaceDiff } from "../src/features/code/Changes";
import { CodeContext } from "../src/features/code/context";
import { DocumentTabs, DocumentView } from "../src/features/code/DocumentView";
import { useDocuments } from "../src/features/code/documents";
import {
  clearFileData,
  type DraftStorage,
  type FileKey,
  hasUnsavedFailure,
  listDrafts,
  loadDraft,
  saveDraft,
  setDraftStorage,
} from "../src/features/code/fileDrafts";
import type { SessionContext } from "../src/features/code/hooks";
import { editorText } from "../src/features/code/useFileEdit";
import { ApiClientError } from "../src/sync/api";
import { useSyncStore } from "../src/sync/store";
import { session } from "./fixtures";

/** The draft database, in memory: it outlives a render, as the real one outlives a page. */
class Memory implements DraftStorage {
  rows = new Map<string, unknown>();
  broken = false;
  async get(key: string) {
    return this.rows.get(key);
  }
  async transact<T>(
    key: string,
    change: (v: unknown) => { result: T; put?: unknown; remove?: boolean },
  ) {
    if (this.broken) throw new Error("quota exceeded");
    const c = change(this.rows.get(key));
    if (c.remove) this.rows.delete(key);
    else if (c.put !== undefined) this.rows.set(key, c.put);
    return c.result;
  }
  async values(prefix: string) {
    return [...this.rows].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
  }
  async clear() {
    this.rows.clear();
  }
}

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const KEY: FileKey = { hostId: "hst_1", workspaceId: "wsp_1", path: "src/a.ts" };
const on = (text: string, sha256: string, editable = true) => ({
  text,
  binary: false,
  truncated: false,
  size: text.length,
  base64: null,
  sha256,
  editable,
});
const refresh = vi.fn();
const diff = { result: null, parsed: new Map(), refresh } as unknown as WorkspaceDiff;
const workspace = {
  id: "wsp_1",
  hostId: "hst_1",
  path: "/r",
  branch: "main",
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const ctx = (over: Record<string, unknown> = {}) =>
  ({
    session: session("ses_1", { workspaceId: "wsp_1" }),
    link: "connected",
    hostName: "nuc",
    workspace,
    ...over,
  }) as unknown as SessionContext;
const page = (c: SessionContext) => (
  <CodeContext.Provider value={{ mobile: false }}>
    <DocumentTabs ctx={c} chat="chat" />
    <DocumentView ctx={c} diff={diff} hidden={false} />
  </CodeContext.Provider>
);

let store: Memory;
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Contents of src/a.ts" });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const confirm = () =>
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Discard draft" }),
  );
const stored = () => screen.findByText("Draft saved on this device");
async function edit(c = ctx()) {
  const r = render(page(c));
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  return r;
}

beforeEach(() => {
  vi.clearAllMocks();
  store = new Memory();
  setDraftStorage(store);
  useAuth.setState({ status: "authenticated", me: { device: { id: "dev_1" } } as never });
  useSyncStore.setState({
    sessions: { ses_1: session("ses_1", { workspaceId: "wsp_1" }) },
    workspaces: { wsp_1: workspace as never },
  });
  api.tools.mockResolvedValue({ search: true, edit: true, actions: true });
  api.file.mockResolvedValue(on("one\n", A));
  useDocuments.getState().clear();
  useDocuments.getState().open("ses_1", { kind: "file", path: "src/a.ts" });
});
afterEach(async () => {
  cleanup();
  await clearFileData();
});

describe("editing", () => {
  it("offers Edit only for a file and a host that take one", async () => {
    api.file.mockResolvedValue(on("one\n", A, false));
    const { unmount } = render(page(ctx()));
    await screen.findByLabelText("File contents");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    unmount();
    api.file.mockResolvedValue(on("one\n", A));
    api.tools.mockResolvedValue({ search: true, edit: false, actions: false });
    render(page(ctx()));
    await screen.findByLabelText("File contents");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("keeps the tab and a draft from the first change, and writes nothing", async () => {
    await edit();
    expect(useDocuments.getState().sessions.ses_1!.docs[0]!.pinned).toBe(false);
    expect(await listDrafts("hst_1", "wsp_1")).toEqual([]);
    type("two\n");
    await stored();
    expect(useDocuments.getState().sessions.ses_1!.docs[0]!.pinned).toBe(true);
    expect(await loadDraft(KEY)).toMatchObject({ text: "two\n", baseSha256: A });
    expect(screen.getByRole("tab", { name: /unsaved draft/ })).toBeTruthy();
    expect(api.writeFile).not.toHaveBeenCalled();
    type("one\n");
    await screen.findByText("No unsaved changes");
    expect(await loadDraft(KEY)).toBeNull();
  });

  it("saves once per keystroke of Cmd+S, from the version it started at", async () => {
    let done!: (v: unknown) => void;
    api.writeFile.mockImplementation(() => new Promise((r) => (done = r)));
    await edit();
    type("two\n");
    fireEvent.keyDown(field(), { key: "s", ctrlKey: true });
    fireEvent.keyDown(field(), { key: "s", metaKey: true });
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(api.writeFile).toHaveBeenCalledWith("wsp_1", {
      file: "src/a.ts",
      text: "two\n",
      expectedSha256: A,
    });
    await act(async () => done({ sha256: B, size: 4 }));
    await screen.findByText("No unsaved changes");
    expect(await loadDraft(KEY)).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("carries what was typed during a save over to the saved version", async () => {
    let done!: (v: unknown) => void;
    api.writeFile.mockImplementationOnce(() => new Promise((r) => (done = r)));
    await edit();
    type("two\n");
    click("Save");
    type("two\nthree\n");
    await act(async () => done({ sha256: B, size: 4 }));
    await waitFor(async () =>
      expect(await loadDraft(KEY)).toMatchObject({ text: "two\nthree\n", baseSha256: B }),
    );
    api.writeFile.mockResolvedValue({ sha256: C, size: 10 });
    click("Save");
    await screen.findByText("No unsaved changes");
    expect(api.writeFile).toHaveBeenLastCalledWith("wsp_1", {
      file: "src/a.ts",
      text: "two\nthree\n",
      expectedSha256: B,
    });
  });

  it("shows CRLF text with plain newlines and without its byte order mark", () => {
    expect(editorText("\ufeffa\r\nb\r\n")).toBe("a\nb\n");
  });

  it("asks before it discards", async () => {
    await edit();
    type("two\n");
    await stored();
    click("Discard");
    expect(field().value).toBe("two\n");
    confirm();
    await waitFor(async () => expect(await loadDraft(KEY)).toBeNull());
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(api.writeFile).not.toHaveBeenCalled();
  });
});

describe("a file that changed on the host", () => {
  const refused = (currentSha256: string | null) =>
    new ApiClientError("conflict", "changed", 409, { currentSha256 });

  it("shows both versions and never offers to overwrite", async () => {
    api.writeFile.mockRejectedValue(refused(B));
    await edit();
    type("mine\n");
    await stored();
    api.file.mockResolvedValue(on("theirs\n", B));
    click("Save");
    await screen.findByText("File changed on host.");
    expect(field().value).toBe("mine\n");
    expect(screen.getByLabelText("File contents").textContent).toContain("theirs");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    fireEvent.keyDown(field(), { key: "s", ctrlKey: true });
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    click("Reload from disk");
    confirm();
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /Contents of/ })).toBeNull());
    expect((await screen.findByLabelText("File contents")).textContent).toContain("theirs");
    expect(await loadDraft(KEY)).toBeNull();
  });

  it("keeps the draft when the file is gone", async () => {
    api.writeFile.mockRejectedValue(refused(null));
    await edit();
    type("mine\n");
    await stored();
    api.file.mockRejectedValue(new ApiClientError("not_found", "gone", 404));
    click("Save");
    await screen.findByText(/removed or replaced/);
    expect(await loadDraft(KEY)).toMatchObject({ text: "mine\n" });
  });

  it("follows the file while there is no edit, and says so once there is", async () => {
    const { rerender } = await edit();
    api.file.mockResolvedValue(on("newer\n", B));
    rerender(page(ctx({ workspace: { ...workspace, updatedAt: "2026-12-01T10:01:00.000Z" } })));
    await waitFor(() => expect(field().value).toBe("newer\n"));
    type("mine\n");
    api.file.mockResolvedValue(on("newest\n", C));
    rerender(page(ctx({ workspace: { ...workspace, updatedAt: "2026-12-01T10:02:00.000Z" } })));
    await screen.findByText("File changed on host.");
    expect(field().value).toBe("mine\n");
  });
});

describe("a save whose answer is lost", () => {
  it("is found written by reading the file, not by writing again", async () => {
    api.writeFile.mockRejectedValue(new ApiClientError("timeout", "no answer", 504));
    await edit();
    type("two\n");
    api.file.mockResolvedValue(on("two\n", B));
    click("Save");
    await screen.findByText("No unsaved changes");
    expect(api.writeFile).toHaveBeenCalledTimes(1);
  });

  it("stays unknown until the host can be asked, then says it was not written", async () => {
    api.writeFile.mockRejectedValue(new ApiClientError("network", "offline", 0));
    await edit();
    type("two\n");
    api.file.mockRejectedValue(new ApiClientError("network", "offline", 0));
    click("Save");
    await screen.findByText(/may or may not be saved/);
    fireEvent.keyDown(field(), { key: "s", ctrlKey: true });
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    api.file.mockResolvedValue(on("one\n", A));
    click("Check again");
    await screen.findByText("Not saved: the file on the host is as it was.");
    expect(field().value).toBe("two\n");
  });

  it("keeps the editor open while the host is away", async () => {
    const { rerender } = await edit();
    type("two\n");
    await stored();
    rerender(page(ctx({ link: "unreachable" })));
    expect(field().value).toBe("two\n");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    expect(screen.getByText(/nuc is not connected/)).toBeTruthy();
  });
});

describe("drafts on this device", () => {
  it("wait to be resumed after a restart, against the version they started from", async () => {
    await saveDraft(KEY, { text: "mine\n", baseSha256: A, expectedRevision: null });
    render(page(ctx()));
    fireEvent.click(await screen.findByRole("button", { name: "Resume draft" }));
    expect(field().value).toBe("mine\n");
    expect(screen.queryByText("File changed on host.")).toBeNull();
  });

  it("show the conflict at once when the file moved on meanwhile", async () => {
    await saveDraft(KEY, { text: "mine\n", baseSha256: A, expectedRevision: null });
    api.file.mockResolvedValue(on("theirs\n", B));
    render(page(ctx()));
    fireEvent.click(await screen.findByRole("button", { name: "Resume draft" }));
    expect(screen.getByText("File changed on host.")).toBeTruthy();
    expect(field().value).toBe("mine\n");
  });

  it("belong to one device and one workspace", async () => {
    await saveDraft(KEY, { text: "mine\n", baseSha256: A, expectedRevision: null });
    await saveDraft(
      { ...KEY, workspaceId: "wsp_2" },
      {
        text: "other\n",
        baseSha256: A,
        expectedRevision: null,
      },
    );
    expect((await listDrafts("hst_1", "wsp_1")).map((d) => d.text)).toEqual(["mine\n"]);
    useAuth.setState({ me: { device: { id: "dev_2" } } as never });
    expect(await listDrafts("hst_1", "wsp_1")).toEqual([]);
  });

  it("do not silently replace another tab's", async () => {
    await edit();
    await saveDraft(KEY, { text: "from the other tab\n", baseSha256: A, expectedRevision: null });
    type("mine\n");
    await screen.findByText("Another tab has its own draft of this file.");
    expect(await loadDraft(KEY)).toMatchObject({ text: "from the other tab\n" });
    click("Keep this one");
    await stored();
    expect(await loadDraft(KEY)).toMatchObject({ text: "mine\n" });
  });

  it("that cannot be stored say so and keep the tab open", async () => {
    store.broken = true;
    await edit();
    type("mine\n");
    await screen.findByText("Draft not saved — keep this tab open");
    expect(hasUnsavedFailure(KEY)).toBe(true);
    act(() => useDocuments.getState().close("ses_1", "file:src/a.ts"));
    act(() => useDocuments.getState().closeAll("ses_1"));
    expect(useDocuments.getState().sessions.ses_1!.docs).toHaveLength(1);
    expect(field().value).toBe("mine\n");
    // Leaving the session and coming back finds it again, without storage.
    cleanup();
    render(page(ctx()));
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe("mine\n");
    store.broken = false;
    type("mine too\n");
    await stored();
    act(() => useDocuments.getState().close("ses_1", "file:src/a.ts"));
    expect(useDocuments.getState().sessions.ses_1!.docs).toHaveLength(0);
  });

  it("go when the person signs out", async () => {
    await edit();
    type("mine\n");
    await stored();
    await act(async () => clearFileData());
    expect(store.rows.size).toBe(0);
    expect(hasUnsavedFailure()).toBe(false);
  });
});
