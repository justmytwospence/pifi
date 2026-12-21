import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Composer drafts and collected review comments, per session, in localStorage.
 * Drafts survive navigation, transient errors and reconnects (spec 18).
 */

const DRAFT_PREFIX = "pifi:draft:";
const REVIEW_PREFIX = "pifi:review:";
const REPLY_PREFIX = "pifi:replynotes:";
export const DRAFT_DEBOUNCE_MS = 300;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null || value === "") localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage full or unavailable: drafts are best effort
  }
}

export function loadDraft(sessionId: string): string {
  return read(DRAFT_PREFIX + sessionId) ?? "";
}

const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; text: string }>();

/** Save a draft after 300 ms of inactivity. */
export function saveDraft(sessionId: string, text: string): void {
  const prev = pending.get(sessionId);
  if (prev) clearTimeout(prev.timer);
  const timer = setTimeout(() => {
    pending.delete(sessionId);
    write(DRAFT_PREFIX + sessionId, text);
  }, DRAFT_DEBOUNCE_MS);
  pending.set(sessionId, { timer, text });
}

/** Write any pending debounced draft now (on unmount or pagehide). */
export function flushDraft(sessionId: string): void {
  const p = pending.get(sessionId);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(sessionId);
  write(DRAFT_PREFIX + sessionId, p.text);
}

/** Save a draft immediately (before navigating to the session). */
export function setDraftNow(sessionId: string, text: string): void {
  const p = pending.get(sessionId);
  if (p) clearTimeout(p.timer);
  pending.delete(sessionId);
  write(DRAFT_PREFIX + sessionId, text);
}

const draftListeners = new Map<string, Set<(text: string) => void>>();

/**
 * Add text to a session's draft from outside its composer (queued messages handed back when a
 * turn is interrupted). An open composer shows it at once; otherwise it waits in storage.
 */
export function appendDraft(sessionId: string, text: string): void {
  const p = pending.get(sessionId);
  const cur = p ? p.text : loadDraft(sessionId);
  const next = [cur.trim() === "" ? null : cur, text].filter(Boolean).join("\n\n");
  setDraftNow(sessionId, next);
  for (const listener of draftListeners.get(sessionId) ?? []) listener(next);
}

/** The draft as the composer shows it, including text still waiting to be saved. */
export function readDraft(sessionId: string): string {
  return pending.get(sessionId)?.text ?? loadDraft(sessionId);
}

/** Replace a session's draft from outside its composer; an open composer shows it at once. */
export function replaceDraft(sessionId: string, text: string): void {
  setDraftNow(sessionId, text);
  for (const listener of draftListeners.get(sessionId) ?? []) listener(text);
}

export function clearDraft(sessionId: string): void {
  const p = pending.get(sessionId);
  if (p) clearTimeout(p.timer);
  pending.delete(sessionId);
  write(DRAFT_PREFIX + sessionId, null);
}

/** Write every debounced draft now (before a page reload or unload). */
export function flushAllDrafts(): void {
  for (const id of [...pending.keys()]) flushDraft(id);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushAllDrafts);
}

/**
 * Draft state for a session's composer: `[text, setText, clear]`. Loads the
 * saved draft when the session changes and saves on every change (debounced).
 */
export function useDraft(sessionId: string | null): [string, (t: string) => void, () => void] {
  const [text, setTextState] = useState(() => (sessionId ? loadDraft(sessionId) : ""));
  const current = useRef(sessionId);
  useEffect(() => {
    current.current = sessionId;
    setTextState(sessionId ? loadDraft(sessionId) : "");
    if (!sessionId) return;
    const listeners = draftListeners.get(sessionId) ?? new Set();
    draftListeners.set(sessionId, listeners);
    listeners.add(setTextState);
    return () => {
      listeners.delete(setTextState);
      if (listeners.size === 0) draftListeners.delete(sessionId);
      flushDraft(sessionId);
    };
  }, [sessionId]);
  const setText = useCallback((t: string) => {
    setTextState(t);
    if (current.current) saveDraft(current.current, t);
  }, []);
  const clear = useCallback(() => {
    setTextState("");
    if (current.current) clearDraft(current.current);
  }, []);
  return [text, setText, clear];
}

/* Review comments collected in Changes and sent as one follow-up (spec 11). */

export interface ReviewComment {
  id: string;
  file: string;
  /** The line's number on `side` (new side when `side` is missing), or null for a file-level comment. */
  line: number | null;
  /** Which side of the diff `line` counts on; missing in comments written before sides. */
  side?: "old" | "new";
  /** The quoted diff line, for context in the follow-up. */
  excerpt: string | null;
  text: string;
  createdAt: string;
}

export function loadReviewComments(sessionId: string): ReviewComment[] {
  const raw = read(REVIEW_PREFIX + sessionId);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as ReviewComment[]) : [];
  } catch {
    return [];
  }
}

/** Mounted `useReviewComments` instances, told when a session's comments change in storage. */
const reviewListeners = new Set<(sessionId: string) => void>();

function notifyReview(sessionId: string): void {
  for (const l of reviewListeners) l(sessionId);
}

export function saveReviewComments(sessionId: string, comments: ReviewComment[]): void {
  write(REVIEW_PREFIX + sessionId, comments.length ? JSON.stringify(comments) : null);
  notifyReview(sessionId);
}

export function clearReviewComments(sessionId: string): void {
  write(REVIEW_PREFIX + sessionId, null);
  notifyReview(sessionId);
}

/** Format collected comments as one follow-up message. */
export function formatReviewFollowUp(comments: ReviewComment[]): string {
  const lines = ["Please address these review comments:", ""];
  for (const c of comments) {
    const where =
      c.line === null ? c.file : `${c.file}:${c.line}${c.side === "old" ? " (removed line)" : ""}`;
    lines.push(`- ${where}: ${c.text}`);
    if (c.excerpt) lines.push(`  > ${c.excerpt}`);
  }
  return lines.join("\n");
}

export function useReviewComments(sessionId: string | null) {
  const [comments, setComments] = useState<ReviewComment[]>(() =>
    sessionId ? loadReviewComments(sessionId) : [],
  );
  useEffect(() => {
    setComments(sessionId ? loadReviewComments(sessionId) : []);
  }, [sessionId]);
  // Another instance (the viewer and the inspector each have one) changed the comments.
  useEffect(() => {
    if (!sessionId) return;
    const listener = (id: string) => {
      if (id === sessionId) setComments(loadReviewComments(sessionId));
    };
    reviewListeners.add(listener);
    return () => {
      reviewListeners.delete(listener);
    };
  }, [sessionId]);
  const update = useCallback(
    (next: ReviewComment[]) => {
      setComments(next);
      if (sessionId) saveReviewComments(sessionId, next);
    },
    [sessionId],
  );
  // Storage is the truth, so an instance that missed a change still appends to the latest list.
  const add = useCallback(
    (c: Omit<ReviewComment, "id" | "createdAt">) => {
      if (!sessionId) return;
      const comment: ReviewComment = {
        ...c,
        id: `rc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
      };
      saveReviewComments(sessionId, [...loadReviewComments(sessionId), comment]);
    },
    [sessionId],
  );
  const remove = useCallback(
    (id: string) => {
      if (!sessionId) return;
      saveReviewComments(
        sessionId,
        loadReviewComments(sessionId).filter((c) => c.id !== id),
      );
    },
    [sessionId],
  );
  const clear = useCallback(() => update([]), [update]);
  return { comments, add, remove, clear, set: update };
}

/* Quotes and comments on parts of a reply, sent in front of the next message. */

export interface ReplyNote {
  id: string;
  quote: string;
  comment: string;
  createdAt: string;
}

/** `> ` before every line; blank lines become `>`. */
export function quoteBlock(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((l) => (l.trim() === "" ? ">" : `> ${l}`))
    .join("\n");
}

/** The draft with a quote appended, ready to type under it. */
export function appendQuote(draft: string, quote: string): string {
  const q = `${quoteBlock(quote)}\n\n`;
  return draft.trim() === "" ? q : `${draft.replace(/\s*$/, "")}\n\n${q}`;
}

/** Notes go first in the message, except for slash commands. */
export function applyReplyNotes(notes: ReplyNote[], text: string): string {
  if (notes.length === 0 || text.trimStart().startsWith("/")) return text;
  const parts = notes.map((n) => `${quoteBlock(n.quote)}\n${n.comment.trim()}`);
  if (text.trim() !== "") parts.push(text.trim());
  return parts.join("\n\n");
}

function loadReplyNotes(sessionId: string): ReplyNote[] {
  const raw = read(REPLY_PREFIX + sessionId);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as ReplyNote[]) : [];
  } catch {
    return [];
  }
}

export interface ReplyNotes {
  notes: ReplyNote[];
  add(n: { quote: string; comment: string }): void;
  remove(id: string): void;
  clear(): void;
}

export function useReplyNotes(sessionId: string | null): ReplyNotes {
  const [notes, setNotes] = useState<ReplyNote[]>(() =>
    sessionId ? loadReplyNotes(sessionId) : [],
  );
  useEffect(() => {
    setNotes(sessionId ? loadReplyNotes(sessionId) : []);
  }, [sessionId]);
  const save = useCallback(
    (next: ReplyNote[]) => {
      if (sessionId) write(REPLY_PREFIX + sessionId, next.length ? JSON.stringify(next) : null);
    },
    [sessionId],
  );
  const add = useCallback(
    (n: { quote: string; comment: string }) => {
      setNotes((prev) => {
        const next = [
          ...prev,
          {
            ...n,
            id: `rn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            createdAt: new Date().toISOString(),
          },
        ];
        save(next);
        return next;
      });
    },
    [save],
  );
  const remove = useCallback(
    (id: string) => {
      setNotes((prev) => {
        const next = prev.filter((x) => x.id !== id);
        save(next);
        return next;
      });
    },
    [save],
  );
  const clear = useCallback(() => {
    setNotes([]);
    save([]);
  }, [save]);
  return { notes, add, remove, clear };
}
