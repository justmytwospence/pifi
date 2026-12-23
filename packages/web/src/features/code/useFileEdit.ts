import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { isApiError } from "../../sync/api";
import { codeApi, type FileContent } from "./api";
import {
  deleteDraftIfRevision,
  type FileDraft,
  type FileKey,
  keepEdit,
  keptEdit,
  saveDraft,
  setUnsavedFailure,
} from "./fileDrafts";

/** A file as the editor shows it, with the hash of the bytes it came from. */
export interface DiskFile {
  text: string;
  sha256: string;
}

/** A text field has "\n" line endings and shows no byte order mark; the host puts both back. */
export function editorText(raw: string): string {
  return raw.replace(/^\ufeff/, "").replaceAll("\r\n", "\n");
}

export function diskFile(c: FileContent): DiskFile | null {
  return c.text !== null && c.sha256 ? { text: editorText(c.text), sha256: c.sha256 } : null;
}

/** Files with an editor open: they stay on screen while their host is away. */
export const useOpenEditors = create<{ keys: Record<string, true> }>()(() => ({ keys: {} }));
export const editorKey = (k: FileKey) => JSON.stringify([k.hostId, k.workspaceId, k.path]);

export type SavePhase =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "error"; message: string }
  /** The host may or may not have written it, and could not be asked yet. */
  | { kind: "unknown"; sent: string; from: string }
  /** The file on the host is another one now; null when it is gone. */
  | { kind: "conflict"; disk: DiskFile | null };

/** Where the edit is kept on this device. `clean`: there is nothing to keep. */
export type StoreState = "clean" | "saving" | "saved" | "failed";

export interface FileEdit {
  text: string;
  dirty: boolean;
  phase: SavePhase;
  stored: StoreState;
  /** Another tab's draft of this file, which this one did not overwrite. */
  other: FileDraft | null;
  change(text: string): void;
  save(): Promise<void>;
  /** Ask the host again what became of a save whose answer was lost. */
  check(): Promise<void>;
  /** The worktree changed: follow the file if there is no edit, else say when it is another one. */
  recheck(): Promise<void>;
  takeOther(): void;
  keepMine(): void;
  /** Drop the edit and its draft; resolves once the draft is gone. */
  discard(): Promise<void>;
}

/** Whether a failed save may still have been written. */
function outcomeUnknown(e: unknown): boolean {
  if (!isApiError(e)) return true;
  return ["network", "http", "timeout", "host_unreachable", "internal"].includes(e.code);
}

/**
 * One file's edit: the text, its draft on this device, and its saves. Every change is kept in
 * memory at once and stored as soon as the last store finished. A save names the version it
 * started from; when its answer is lost the file is read again, never written again unasked.
 */
export function useFileEdit(
  key: FileKey,
  disk: DiskFile,
  draft: FileDraft | null,
  on: { firstChange: () => void; saved: (file: DiskFile) => void },
): FileEdit {
  const [start] = useState(() => keptEdit(key) ?? draft);
  const [text, setText] = useState(start?.text ?? disk.text);
  const now = useRef(text);
  // The text of the version an older draft started from is not kept: it counts as changed, unless
  // the host already has what it says (its save went through and the answer was lost).
  const outdated = !!start && start.baseSha256 !== disk.sha256 && start.text !== disk.text;
  const base = useRef<{ sha256: string; text: string | null }>(
    outdated ? { sha256: start.baseSha256, text: null } : { sha256: disk.sha256, text: disk.text },
  );
  const revision = useRef(start?.revision ?? null);
  const [phase, setPhase] = useState<SavePhase>(() =>
    outdated ? { kind: "conflict", disk } : { kind: "idle" },
  );
  const [stored, setStored] = useState<StoreState>(start ? "saved" : "clean");
  const [other, setOther] = useState<FileDraft | null>(null);
  const [, setVersion] = useState(0);
  const latest = useRef(on);
  latest.current = on;
  const id = editorKey(key);
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    useOpenEditors.setState((s) => ({ keys: { ...s.keys, [id]: true } }));
    return () =>
      useOpenEditors.setState((s) => {
        const { [id]: _closed, ...keys } = s.keys;
        return { keys };
      });
  }, [id]);

  const isDirty = () => base.current.text === null || now.current !== base.current.text;

  const writing = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: everything it reads is a ref
  const persist = useCallback((): Promise<void> => {
    if (writing.current) {
      again.current = true;
      return writing.current;
    }
    const k = keyRef.current;
    const run = async () => {
      try {
        do {
          again.current = false;
          if (!isDirty()) {
            keepEdit(k, null);
            if (revision.current !== null) await deleteDraftIfRevision(k, revision.current);
            revision.current = null;
            setUnsavedFailure(k, false);
            if (!again.current) setStored("clean");
            continue;
          }
          const edit = { text: now.current, baseSha256: base.current.sha256 };
          setStored("saving");
          const r = await saveDraft(k, { ...edit, expectedRevision: revision.current });
          if (r.ok) {
            revision.current = r.draft.revision;
            keepEdit(k, { ...edit, revision: r.draft.revision });
            setUnsavedFailure(k, false);
            if (!again.current) setStored("saved");
          } else if (r.current) {
            // Another tab got there first: say so instead of replacing what it holds.
            setOther(r.current);
            setStored("failed");
            setUnsavedFailure(k, true);
            return;
          } else {
            // The draft this one continued was saved or discarded elsewhere: start a new one.
            revision.current = null;
            again.current = true;
          }
        } while (again.current);
      } catch {
        setStored("failed");
        setUnsavedFailure(k, true);
      } finally {
        writing.current = null;
      }
    };
    writing.current = run();
    return writing.current;
  }, []);

  // A resumed draft that says what the file says already is done with.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for what editing began with
  useEffect(() => {
    if (start && !isDirty()) void persist();
  }, []);

  const change = (next: string) => {
    if (next === now.current) return;
    if (!isDirty()) latest.current.firstChange();
    now.current = next;
    setText(next);
    keepEdit(key, { text: next, baseSha256: base.current.sha256, revision: revision.current });
    setPhase((p) => (p.kind === "error" ? { kind: "idle" } : p));
    void persist();
  };

  /** The host has `sent` as version `sha256`; what was typed since is an edit of that one. */
  const settle = (sent: string, sha256: string) => {
    base.current = { sha256, text: sent };
    setPhase({ kind: "idle" });
    setVersion((v) => v + 1);
    latest.current.saved({ text: sent, sha256 });
    void persist();
  };

  const look = async (sent: string, from: string) => {
    try {
      const found = diskFile(await codeApi.file(key.workspaceId, key.path));
      if (found?.text === sent) settle(sent, found.sha256);
      else if (found?.sha256 === from)
        setPhase({ kind: "error", message: "Not saved: the file on the host is as it was." });
      else setPhase({ kind: "conflict", disk: found });
    } catch (e) {
      if (isApiError(e, "not_found")) setPhase({ kind: "conflict", disk: null });
      else setPhase({ kind: "unknown", sent, from });
    }
  };

  const sending = useRef(false);
  const save = async () => {
    if (sending.current || !isDirty() || phase.kind === "conflict" || phase.kind === "unknown")
      return;
    sending.current = true;
    const sent = now.current;
    const from = base.current.sha256;
    setPhase({ kind: "saving" });
    try {
      const r = await codeApi.writeFile(key.workspaceId, {
        file: key.path,
        text: sent,
        expectedSha256: from,
      });
      settle(sent, r.sha256);
    } catch (e) {
      const changed =
        isApiError(e, "conflict") &&
        typeof e.details === "object" &&
        e.details !== null &&
        "currentSha256" in e.details;
      if (changed || outcomeUnknown(e)) await look(sent, from);
      else setPhase({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      sending.current = false;
    }
  };

  const check = async () => {
    if (phase.kind === "unknown") await look(phase.sent, phase.from);
  };

  const recheck = async () => {
    if (sending.current || phase.kind !== "idle") return;
    let found: DiskFile | null;
    try {
      found = diskFile(await codeApi.file(key.workspaceId, key.path));
    } catch {
      // Gone or unreachable: Save says so when it matters.
      return;
    }
    if (!found || sending.current || found.sha256 === base.current.sha256) return;
    if (found.text === now.current) settle(found.text, found.sha256);
    else if (isDirty()) setPhase({ kind: "conflict", disk: found });
    else {
      now.current = found.text;
      setText(found.text);
      settle(found.text, found.sha256);
    }
  };

  const takeOther = () => {
    if (!other) return;
    now.current = other.text;
    setText(other.text);
    revision.current = other.revision;
    if (other.baseSha256 !== base.current.sha256)
      base.current = { sha256: other.baseSha256, text: null };
    setOther(null);
    void persist();
  };
  const keepMine = () => {
    if (!other) return;
    revision.current = other.revision;
    setOther(null);
    void persist();
  };

  const discard = async () => {
    // Nothing left to keep: the next store deletes the draft, whichever version it is at.
    base.current = { ...base.current, text: now.current };
    if (other) revision.current = null;
    setOther(null);
    await persist();
    await writing.current;
  };

  return {
    text,
    dirty: isDirty(),
    phase,
    stored,
    other,
    change,
    save,
    check,
    recheck,
    takeOther,
    keepMine,
    discard,
  };
}
