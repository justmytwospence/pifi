/**
 * Unsaved file edits and recently opened files, kept on this device in a database of their own so
 * they survive a restart. Everything is scoped to the signed-in device, and only text somebody has
 * changed is ever stored: recents hold paths alone.
 */

import { PiFiError } from "@pifi/protocol";
import { useEffect, useMemo, useState } from "react";
// auth.ts clears this module on sign-out, so the two import each other. Only call this inside
// functions: nothing here may need auth while the modules are still loading.
import { currentDeviceId } from "../../app/auth";

/** One file of one workspace. The device half of the key is added here. */
export interface FileKey {
  hostId: string;
  workspaceId: string;
  path: string;
}

export interface FileDraft extends FileKey {
  text: string;
  /** Hash of the file the edit started from, to notice a change on the host. */
  baseSha256: string;
  /** Changes on every save and is never reused, so a stale tab cannot pass for current. */
  revision: number;
  updatedAt: number;
}

export type DraftSaveState = "saving" | "saved" | "failed";

export type SaveDraftResult =
  | { ok: true; draft: FileDraft }
  | { ok: false; reason: "conflict"; current: FileDraft | null };

/** What to do with a record that was just read; neither `put` nor `remove` leaves it alone. */
export interface DraftChange<T> {
  result: T;
  put?: unknown;
  remove?: boolean;
}

export interface DraftStorage {
  get(key: string): Promise<unknown>;
  /**
   * Read and change one record in a single transaction, so no other tab writes in between.
   * Resolves only once the change is committed.
   */
  transact<T>(key: string, change: (current: unknown) => DraftChange<T>): Promise<T>;
  values(prefix: string): Promise<unknown[]>;
  clear(): Promise<void>;
}

const DB_NAME = "pifi-files";
const STORE = "kv";
const MAX_RECENT = 12;

let dbPromise: Promise<IDBDatabase> | null = null;

/** Unlike the sync cache there is no fallback: a draft that cannot be stored must say so. */
function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined")
      return reject(new PiFiError("internal", "This browser cannot store drafts"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      const forget = () => {
        dbPromise = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    // Try again next time rather than staying broken until a reload.
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

/** `fn` queues requests and returns how to read their outcome once the transaction commits. */
function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => () => T): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const outcome = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(outcome());
        tx.onabort = () => reject(tx.error ?? new PiFiError("internal", "Draft storage failed"));
      }),
  );
}

const indexedDbStorage: DraftStorage = {
  get: (key) =>
    idb("readonly", (s) => {
      const req = s.get(key);
      return () => req.result as unknown;
    }),
  transact: <T>(key: string, change: (current: unknown) => DraftChange<T>) =>
    idb("readwrite", (s) => {
      let out: DraftChange<T>;
      const req = s.get(key);
      req.onsuccess = () => {
        out = change(req.result);
        if (out.remove) s.delete(key);
        else if (out.put !== undefined) s.put(out.put, key);
      };
      return () => out.result;
    }),
  values: (prefix) =>
    idb("readonly", (s) => {
      const req = s.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
      return () => req.result as unknown[];
    }),
  clear: () =>
    idb("readwrite", (s) => {
      s.clear();
      return () => undefined;
    }),
};

let storage = indexedDbStorage;

/** Swap the backend (tests); null restores IndexedDB. */
export function setDraftStorage(next: DraftStorage | null): void {
  storage = next ?? indexedDbStorage;
}

/** Bumped by every purge: work started under an older number is dropped. */
let epoch = 0;
let queue: Promise<unknown> = Promise.resolve();
let lastRevision = 0;
const listeners = new Set<() => void>();
const failures = new Set<string>();

/** Writes run one at a time, in the order they were asked for. */
function serialize<T>(op: () => Promise<T>): Promise<T> {
  const next = queue.then(op);
  queue = next.catch(() => {});
  return next;
}

/**
 * A write that a purge overtakes, whether still queued or mid-transaction, does nothing and
 * resolves to null.
 */
function write<T>(key: string, change: (current: unknown) => DraftChange<T>): Promise<T | null> {
  const started = epoch;
  return serialize(async () => {
    if (started !== epoch) return null;
    return storage.transact<T | null>(key, (current) =>
      started === epoch ? change(current) : { result: null },
    );
  });
}

/** Reads see the writes already asked for, and return nothing if a purge overtakes them. */
async function read<T>(op: () => Promise<T>, empty: T): Promise<T> {
  const started = epoch;
  await queue;
  const value = await op();
  return started === epoch ? value : empty;
}

function storageKey(table: "draft" | "recent", ...parts: string[]): string {
  return `${table}:${JSON.stringify(parts)}`;
}

const draftKey = (deviceId: string, k: FileKey) =>
  storageKey("draft", deviceId, k.hostId, k.workspaceId, k.path);

/** Time based, so a draft made again after a delete does not repeat an old revision. */
function nextRevision(previous: number): number {
  lastRevision = Math.max(previous + 1, lastRevision + 1, Date.now());
  return lastRevision;
}

/** Tells this browser's other tabs that something changed; it carries nothing about what. */
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("pifi-files");
if (channel) channel.onmessage = () => tell();
// In a test's Node process the channel must not keep it alive.
(channel as unknown as { unref?: () => void } | null)?.unref?.();

function tell(): void {
  for (const fn of listeners) fn();
}

function notify(): void {
  tell();
  channel?.postMessage(null);
}

export async function loadDraft(key: FileKey): Promise<FileDraft | null> {
  const deviceId = currentDeviceId();
  if (!deviceId) return null;
  return read(async () => {
    const value = await storage.get(draftKey(deviceId, key));
    return (value as FileDraft | undefined) ?? null;
  }, null);
}

/**
 * Store an edit if the draft is still at `expectedRevision` (null: there is none yet). Rejects when
 * it could not be stored, including when a sign-out purge overtook it.
 */
export async function saveDraft(
  key: FileKey,
  edit: { text: string; baseSha256: string; expectedRevision: number | null },
): Promise<SaveDraftResult> {
  const deviceId = currentDeviceId();
  if (!deviceId) throw new PiFiError("unauthorized", "Sign in to keep drafts");
  const result = await write<SaveDraftResult>(draftKey(deviceId, key), (value) => {
    const current = (value as FileDraft | undefined) ?? null;
    if ((current?.revision ?? null) !== edit.expectedRevision)
      return { result: { ok: false, reason: "conflict", current } };
    const draft: FileDraft = {
      hostId: key.hostId,
      workspaceId: key.workspaceId,
      path: key.path,
      text: edit.text,
      baseSha256: edit.baseSha256,
      revision: nextRevision(current?.revision ?? 0),
      updatedAt: Date.now(),
    };
    return { put: draft, result: { ok: true, draft } };
  });
  if (!result) throw new PiFiError("unauthorized", "Signed out before the draft was saved");
  if (result.ok) notify();
  return result;
}

/** Drop a draft unless it has been edited since `revision`. */
export async function deleteDraftIfRevision(key: FileKey, revision: number): Promise<boolean> {
  const deviceId = currentDeviceId();
  if (!deviceId) return false;
  const removed = await write<boolean>(draftKey(deviceId, key), (value) => {
    const match = (value as FileDraft | undefined)?.revision === revision;
    return { remove: match, result: match };
  });
  if (removed) notify();
  return removed ?? false;
}

/** This workspace's drafts, newest first. */
export async function listDrafts(hostId: string, workspaceId: string): Promise<FileDraft[]> {
  const deviceId = currentDeviceId();
  if (!deviceId) return [];
  const prefix = `${storageKey("draft", deviceId, hostId, workspaceId).slice(0, -1)},`;
  const drafts = await read(async () => (await storage.values(prefix)) as FileDraft[], []);
  return drafts.sort((a, b) => b.updatedAt - a.updatedAt || b.revision - a.revision);
}

/** Note a file as opened. Recents are a convenience, so a storage failure is ignored. */
export async function rememberFile(key: FileKey): Promise<void> {
  const deviceId = currentDeviceId();
  if (!deviceId) return;
  try {
    await write(storageKey("recent", deviceId, key.hostId, key.workspaceId), (value) => {
      const paths = (value as string[] | undefined) ?? [];
      const next = [key.path, ...paths.filter((p) => p !== key.path)].slice(0, MAX_RECENT);
      return { put: next, result: true };
    });
    notify();
  } catch {
    // best effort
  }
}

/** Recently opened paths, newest first; empty when they cannot be read. */
export async function recentFiles(hostId: string, workspaceId: string): Promise<string[]> {
  const deviceId = currentDeviceId();
  if (!deviceId) return [];
  try {
    return await read(async () => {
      const value = await storage.get(storageKey("recent", deviceId, hostId, workspaceId));
      return (value as string[] | undefined) ?? [];
    }, []);
  } catch {
    return [];
  }
}

/**
 * Forget every draft and recent file, for sign-out and revocation. The epoch moves before anything
 * is awaited, so a write already under way cannot land afterwards.
 */
export async function clearFileData(): Promise<void> {
  epoch++;
  failures.clear();
  kept.clear();
  guardLeaving();
  try {
    await serialize(() => storage.clear());
  } catch {
    // as for the sync cache, sign-out carries on
  }
  notify();
}

/** Call `fn` after drafts are saved, deleted or cleared in this tab. */
export function subscribeDrafts(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** `listDrafts`, kept current. Empty while loading and when drafts cannot be read. */
export const useDrafts = (hostId: string, workspaceId: string): FileDraft[] =>
  useStored(listDrafts, hostId, workspaceId);

/** `recentFiles`, kept current. */
export const useRecentFiles = (hostId: string, workspaceId: string): string[] =>
  useStored(recentFiles, hostId, workspaceId);

function useStored<T>(
  read: (hostId: string, workspaceId: string) => Promise<T[]>,
  hostId: string,
  workspaceId: string,
): T[] {
  const scope = JSON.stringify([hostId, workspaceId]);
  const [loaded, setLoaded] = useState<{ scope: string; rows: T[] }>({ scope, rows: [] });
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = () => {
      const n = ++latest;
      const show = (rows: T[]) => {
        if (live && n === latest) setLoaded({ scope, rows });
      };
      read(hostId, workspaceId).then(show, () => show([]));
    };
    load();
    const unsubscribe = subscribeDrafts(load);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [read, hostId, workspaceId, scope]);
  // Never show the previous workspace's while the next one's load.
  return useMemo(() => (loaded.scope === scope ? loaded.rows : []), [loaded, scope]);
}

const failureKey = (k: FileKey) => JSON.stringify([k.hostId, k.workspaceId, k.path]);

/** An edit as last typed, whether or not it could be stored; `revision` is its draft's. */
export interface KeptEdit {
  text: string;
  baseSha256: string;
  revision: number | null;
}
/** This page's edits, so that leaving a file or a session and coming back loses nothing. */
const kept = new Map<string, KeptEdit>();
export const keptEdit = (key: FileKey): KeptEdit | null => kept.get(failureKey(key)) ?? null;
export function keepEdit(key: FileKey, edit: KeptEdit | null): void {
  if (edit) kept.set(failureKey(key), edit);
  else kept.delete(failureKey(key));
}

/** Whether an edit (of this file, or of any) exists only in memory: leaving would lose it. */
export function hasUnsavedFailure(key?: FileKey): boolean {
  return key ? failures.has(failureKey(key)) : failures.size > 0;
}

/** Note that a file's edit could not be stored, or now is. The browser asks before leaving then. */
export function setUnsavedFailure(key: FileKey, failed: boolean): void {
  if (failed) failures.add(failureKey(key));
  else failures.delete(failureKey(key));
  guardLeaving();
  tell();
}

const askToStay = (e: BeforeUnloadEvent) => e.preventDefault();
/** Installed only while needed: a page with an unload handler cannot be kept for Back. */
function guardLeaving(): void {
  if (typeof window === "undefined") return;
  if (failures.size > 0) window.addEventListener("beforeunload", askToStay);
  else window.removeEventListener("beforeunload", askToStay);
}
