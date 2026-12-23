/** The files and diffs open in a session's viewer: editor-style tabs with one preview tab. */
import type { MediaRef } from "@pifi/protocol";
import { create } from "zustand";
import type { DiffScope } from "./commits";

export type DocRef =
  /** `line` (one-based) is where to look, not part of which file it is. */
  | { kind: "file"; path: string; line?: number }
  | { kind: "diff"; path: string; scope: DiffScope }
  /** A transcript image; `path` is its file name. */
  | { kind: "media"; path: string; media: MediaRef };

export interface OpenDoc {
  id: string;
  ref: DocRef;
  /** An unpinned (preview) tab is replaced by the next file opened with a single click. */
  pinned: boolean;
  /** The line to show; `n` grows each time one is asked for, so the same line can be shown again. */
  reveal?: { line: number; n: number };
}

export interface SessionDocs {
  docs: OpenDoc[];
  /** The tab shown; null shows the chat. */
  active: string | null;
}

/** Stable value for sessions with nothing open (a selector must not return a fresh object). */
export const NO_DOCS: SessionDocs = { docs: [], active: null };

export function docId(ref: DocRef): string {
  if (ref.kind === "media") return `media:${ref.media.sha256}`;
  return ref.kind === "file" ? `file:${ref.path}` : `diff:${ref.scope}:${ref.path}`;
}

export function openDoc(s: SessionDocs, ref: DocRef, pin: boolean): SessionDocs {
  const id = docId(ref);
  const line = ref.kind === "file" ? ref.line : undefined;
  const existing = s.docs.find((d) => d.id === id);
  if (existing) {
    const change = {
      ...(pin && !existing.pinned ? { pinned: true } : {}),
      ...(line ? { reveal: { line, n: (existing.reveal?.n ?? 0) + 1 } } : {}),
    };
    return {
      docs: Object.keys(change).length
        ? s.docs.map((d) => (d.id === id ? { ...d, ...change } : d))
        : s.docs,
      active: id,
    };
  }
  const doc: OpenDoc = {
    id,
    ref: ref.kind === "file" ? { kind: "file", path: ref.path } : ref,
    pinned: pin,
    ...(line ? { reveal: { line, n: 1 } } : {}),
  };
  const preview = pin ? -1 : s.docs.findIndex((d) => !d.pinned);
  if (preview >= 0) {
    const docs = [...s.docs];
    docs[preview] = doc;
    return { docs, active: id };
  }
  const at = s.active === null ? s.docs.length : s.docs.findIndex((d) => d.id === s.active) + 1;
  const docs = [...s.docs];
  docs.splice(at, 0, doc);
  return { docs, active: id };
}

export function closeDoc(s: SessionDocs, id: string): SessionDocs {
  const i = s.docs.findIndex((d) => d.id === id);
  if (i < 0) return s;
  const docs = s.docs.filter((d) => d.id !== id);
  if (s.active !== id) return { docs, active: s.active };
  return { docs, active: (docs[i] ?? docs[i - 1])?.id ?? null };
}

/** Close every tab but `id` and those `keep` holds. */
export function closeOtherDocs(
  s: SessionDocs,
  id: string,
  keep: (d: OpenDoc) => boolean = () => false,
): SessionDocs {
  if (!s.docs.some((d) => d.id === id)) return s;
  return { docs: s.docs.filter((d) => d.id === id || keep(d)), active: id };
}

/** Show another file or scope in the tab `id`, keeping its place and pin. */
export function replaceDoc(s: SessionDocs, id: string, ref: DocRef): SessionDocs {
  const next = docId(ref);
  if (next === id) return activateDoc(s, id);
  if (s.docs.some((d) => d.id === next)) return activateDoc(s, next);
  const i = s.docs.findIndex((d) => d.id === id);
  if (i < 0) return s;
  const docs = [...s.docs];
  docs[i] = { id: next, ref, pinned: docs[i]!.pinned };
  return { docs, active: next };
}

export function pinDoc(s: SessionDocs, id: string): SessionDocs {
  const d = s.docs.find((x) => x.id === id);
  if (!d || d.pinned) return s;
  return { ...s, docs: s.docs.map((x) => (x.id === id ? { ...x, pinned: true } : x)) };
}

export function activateDoc(s: SessionDocs, id: string | null): SessionDocs {
  if (id === null) return s.active === null ? s : { ...s, active: null };
  if (!s.docs.some((d) => d.id === id) || s.active === id) return s;
  return { ...s, active: id };
}

/** A path relative to the workspace root (the transcript names files by absolute path). */
export function workspaceRelative(path: string, wsPath: string | null): string {
  const rel = wsPath && path.startsWith(`${wsPath}/`) ? path.slice(wsPath.length + 1) : path;
  return rel.replace(/^\.\//, "");
}

/** What a tab shows besides the file's name: the folder, when another open file has the same name. */
export function docLabels(docs: OpenDoc[]): Map<string, { name: string; hint: string | null }> {
  const base = (p: string) => p.split("/").pop() ?? p;
  const out = new Map<string, { name: string; hint: string | null }>();
  for (const d of docs) {
    const name = base(d.ref.path);
    const clash = docs.some((o) => o.ref.path !== d.ref.path && base(o.ref.path) === name);
    let hint: string | null = null;
    if (clash) {
      const parts = d.ref.path.split("/");
      hint = parts.length > 1 ? (parts[parts.length - 2] ?? "/") : "/";
    }
    out.set(d.id, { name, hint });
  }
  return out;
}

/** Short name of a diff scope for a tab: nothing for all changes. */
export function scopeHint(scope: DiffScope): string | null {
  if (scope === "all") return null;
  if (scope === "uncommitted") return "uncommitted";
  return scope.slice(0, 7);
}

interface DocumentsStore {
  sessions: Record<string, SessionDocs>;
  /** The session whose viewer fills the window (navigator and inspector hidden), if any. */
  maximizedSessionId: string | null;
  /**
   * Sessions whose documents take the conversation's place even where there is room beside it
   * ("Document in main pane"). In memory, for this page.
   */
  inMain: Record<string, true>;
  open(sessionId: string, ref: DocRef, pin?: boolean): void;
  close(sessionId: string, id: string): void;
  closeOthers(sessionId: string, id: string): void;
  closeAll(sessionId: string): void;
  replace(sessionId: string, id: string, ref: DocRef): void;
  pin(sessionId: string, id: string): void;
  activate(sessionId: string, id: string | null): void;
  setMaximized(sessionId: string, v: boolean): void;
  setInMain(sessionId: string, v: boolean): void;
  /** Forget every session's tabs (sign-out). */
  clear(): void;
}

/** Whether a tab may close; false keeps it (an edit that is stored nowhere else). */
let mayClose: (sessionId: string, doc: OpenDoc) => boolean = () => true;
export function setCloseGuard(guard: typeof mayClose): void {
  mayClose = guard;
}

export const useDocuments = create<DocumentsStore>()((set) => {
  /** Apply `f` to one session's tabs; showing the chat again ends that session's maximized view. */
  const update = (sessionId: string, f: (s: SessionDocs) => SessionDocs) =>
    set((st) => {
      const prev = st.sessions[sessionId] ?? NO_DOCS;
      const next = f(prev);
      if (next === prev) return st;
      return {
        sessions: { ...st.sessions, [sessionId]: next },
        maximizedSessionId:
          next.active === null && st.maximizedSessionId === sessionId
            ? null
            : st.maximizedSessionId,
      };
    });
  return {
    sessions: {},
    maximizedSessionId: null,
    inMain: {},
    open: (sessionId, ref, pin = false) => update(sessionId, (s) => openDoc(s, ref, pin)),
    close: (sessionId, id) =>
      update(sessionId, (s) => {
        const doc = s.docs.find((d) => d.id === id);
        return doc && mayClose(sessionId, doc) ? closeDoc(s, id) : s;
      }),
    closeOthers: (sessionId, id) =>
      update(sessionId, (s) => closeOtherDocs(s, id, (d) => !mayClose(sessionId, d))),
    closeAll: (sessionId) =>
      update(sessionId, (s) => {
        const docs = s.docs.filter((d) => !mayClose(sessionId, d));
        if (docs.length === s.docs.length) return s;
        return docs.length > 0 ? { docs, active: docs[0]!.id } : NO_DOCS;
      }),
    replace: (sessionId, id, ref) => update(sessionId, (s) => replaceDoc(s, id, ref)),
    pin: (sessionId, id) => update(sessionId, (s) => pinDoc(s, id)),
    activate: (sessionId, id) => update(sessionId, (s) => activateDoc(s, id)),
    setMaximized: (sessionId, v) =>
      set((st) => ({
        maximizedSessionId: v
          ? sessionId
          : st.maximizedSessionId === sessionId
            ? null
            : st.maximizedSessionId,
      })),
    setInMain: (sessionId, v) =>
      set((st) => {
        const { [sessionId]: _was, ...rest } = st.inMain;
        return { inMain: v ? { ...rest, [sessionId]: true } : rest };
      }),
    clear: () => set({ sessions: {}, maximizedSessionId: null, inMain: {} }),
  };
});

/** Whether this session's viewer is maximized: only while one of its documents is shown. */
export function useMaximized(sessionId: string | null): boolean {
  return useDocuments(
    (s) =>
      !!sessionId &&
      s.maximizedSessionId === sessionId &&
      (s.sessions[sessionId]?.active ?? null) !== null,
  );
}

export function useSessionDocuments(sessionId: string): SessionDocs {
  return useDocuments((s) => s.sessions[sessionId] ?? NO_DOCS);
}

export function useActiveDocument(sessionId: string): OpenDoc | null {
  return useDocuments((s) => {
    const sd = s.sessions[sessionId];
    return sd?.docs.find((d) => d.id === sd.active) ?? null;
  });
}
