import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearFileData,
  type DraftChange,
  type DraftStorage,
  deleteDraftIfRevision,
  type FileKey,
  hasUnsavedFailure,
  listDrafts,
  loadDraft,
  recentFiles,
  rememberFile,
  saveDraft,
  setDraftStorage,
  setUnsavedFailure,
  subscribeDrafts,
} from "../src/features/code/fileDrafts";

const auth = vi.hoisted(() => ({ device: "d1" as string | null }));
vi.mock("../src/app/auth", () => ({ currentDeviceId: () => auth.device }));

/** IndexedDB's promises in memory: each change is atomic, and can be held back or made to fail. */
class Memory implements DraftStorage {
  readonly data = new Map<string, unknown>();
  broken = false;
  private gate: Promise<void> | null = null;
  entered = 0;

  /** Hold every change that starts from now until the returned function is called. */
  hold(): () => void {
    let release = () => {};
    this.gate = new Promise<void>((resolve) => {
      release = () => {
        this.gate = null;
        resolve();
      };
    });
    return release;
  }
  private check() {
    if (this.broken) throw new Error("quota exceeded");
  }
  async get(key: string) {
    this.check();
    return structuredClone(this.data.get(key));
  }
  async transact<T>(key: string, change: (current: unknown) => DraftChange<T>) {
    this.entered++;
    await this.gate;
    this.check();
    const out = change(structuredClone(this.data.get(key)));
    if (out.remove) this.data.delete(key);
    else if (out.put !== undefined) this.data.set(key, structuredClone(out.put));
    return out.result;
  }
  async values(prefix: string) {
    this.check();
    return [...this.data].filter(([k]) => k.startsWith(prefix)).map(([, v]) => structuredClone(v));
  }
  async clear() {
    this.check();
    this.data.clear();
  }
}

const KEY: FileKey = { hostId: "h1", workspaceId: "w1", path: "src/a.ts" };
let memory: Memory;

const save = (text: string, expectedRevision: number | null = null, key: FileKey = KEY) =>
  saveDraft(key, { text, baseSha256: "base", expectedRevision });

async function saved(text: string, expectedRevision: number | null = null, key: FileKey = KEY) {
  const r = await save(text, expectedRevision, key);
  if (!r.ok) throw new Error("conflict");
  return r.draft;
}

beforeEach(() => {
  auth.device = "d1";
  memory = new Memory();
  setDraftStorage(memory);
});
afterEach(async () => {
  memory.broken = false;
  await clearFileData();
  setDraftStorage(null);
  vi.useRealTimers();
});

describe("drafts", () => {
  it("scopes drafts and recents by device, host and workspace", async () => {
    await saved("mine");
    await rememberFile(KEY);
    for (const other of [
      { ...KEY, hostId: "h2" },
      { ...KEY, workspaceId: "w10" },
    ]) {
      expect(await loadDraft(other)).toBeNull();
      expect(await listDrafts(other.hostId, other.workspaceId)).toEqual([]);
      expect(await recentFiles(other.hostId, other.workspaceId)).toEqual([]);
    }
    auth.device = "d2";
    expect(await loadDraft(KEY)).toBeNull();
    expect(await listDrafts("h1", "w1")).toEqual([]);
    expect(await recentFiles("h1", "w1")).toEqual([]);
    auth.device = "d1";
    expect((await loadDraft(KEY))?.text).toBe("mine");
  });

  it("lists a workspace's drafts newest first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    await saved("old");
    vi.setSystemTime(2000);
    await saved("new", null, { ...KEY, path: "b.ts" });
    expect((await listDrafts("h1", "w1")).map((d) => d.text)).toEqual(["new", "old"]);
  });

  it("refuses a save or delete from a tab that has fallen behind", async () => {
    const first = await saved("one");
    const second = await saved("two", first.revision);
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(await save("stale", first.revision)).toEqual({
      ok: false,
      reason: "conflict",
      current: second,
    });
    expect(await save("stale", null)).toMatchObject({ ok: false, current: { text: "two" } });
    expect(await deleteDraftIfRevision(KEY, first.revision)).toBe(false);
    expect(await deleteDraftIfRevision(KEY, second.revision)).toBe(true);
    expect(await save("gone", second.revision)).toMatchObject({ ok: false, current: null });
    expect((await saved("again")).revision).toBeGreaterThan(second.revision);
  });

  it("lets only one of two simultaneous saves win", async () => {
    const results = await Promise.all([save("left"), save("right")]);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect((await loadDraft(KEY))?.text).toBe("left");
  });

  it("purges everything, including writes started before the purge", async () => {
    await saved("kept until sign-out", null, { ...KEY, path: "b.ts" });
    const release = memory.hold();
    const running = save("in flight");
    const queued = save("queued", null, { ...KEY, path: "c.ts" });
    const recent = rememberFile(KEY);
    const outcomes = Promise.allSettled([running, queued]);
    await vi.waitFor(() => expect(memory.entered).toBe(2));
    setUnsavedFailure({ hostId: "h", workspaceId: "w", path: "k" }, true);
    const cleared = clearFileData();
    release();
    await Promise.all([cleared, recent]);
    expect((await outcomes).map((o) => o.status)).toEqual(["rejected", "rejected"]);
    expect(memory.data.size).toBe(0);
    expect(hasUnsavedFailure()).toBe(false);
    await saved("after");
    expect(memory.data.size).toBe(1);
  });

  it("rejects when storage fails, and carries on afterwards", async () => {
    memory.broken = true;
    await expect(save("lost")).rejects.toThrow("quota exceeded");
    await expect(loadDraft(KEY)).rejects.toThrow("quota exceeded");
    await expect(listDrafts("h1", "w1")).rejects.toThrow("quota exceeded");
    await expect(rememberFile(KEY)).resolves.toBeUndefined();
    await expect(recentFiles("h1", "w1")).resolves.toEqual([]);
    await expect(clearFileData()).resolves.toBeUndefined();
    memory.broken = false;
    await saved("kept");
  });

  it("rejects without IndexedDB or a signed-in device", async () => {
    setDraftStorage(null);
    await expect(save("x")).rejects.toMatchObject({ code: "internal" });
    setDraftStorage(memory);
    auth.device = null;
    await expect(save("x")).rejects.toMatchObject({ code: "unauthorized" });
    expect(memory.data.size).toBe(0);
  });

  it("tells subscribers about saves, deletes and purges", async () => {
    const changed = vi.fn();
    const unsubscribe = subscribeDrafts(changed);
    const draft = await saved("one");
    await save("stale");
    await deleteDraftIfRevision(KEY, draft.revision);
    await clearFileData();
    expect(changed).toHaveBeenCalledTimes(3);
    unsubscribe();
    await saved("two");
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("tracks which edits are only in memory", () => {
    setUnsavedFailure({ hostId: "h", workspaceId: "w", path: "a" }, true);
    setUnsavedFailure({ hostId: "h", workspaceId: "w", path: "b" }, true);
    setUnsavedFailure({ hostId: "h", workspaceId: "w", path: "a" }, false);
    expect(hasUnsavedFailure()).toBe(true);
    setUnsavedFailure({ hostId: "h", workspaceId: "w", path: "b" }, false);
    expect(hasUnsavedFailure()).toBe(false);
  });
});

describe("recent files", () => {
  it("keeps the 12 newest unique paths, holding nothing but paths", async () => {
    for (let i = 0; i < 14; i++) await rememberFile({ ...KEY, path: `f${i}` });
    await rememberFile({ ...KEY, path: "f5" });
    expect(await recentFiles("h1", "w1")).toEqual([
      "f5",
      ...[13, 12, 11, 10, 9, 8, 7, 6, 4, 3, 2].map((i) => `f${i}`),
    ]);
    expect([...memory.data.values()]).toEqual([await recentFiles("h1", "w1")]);
  });
});
