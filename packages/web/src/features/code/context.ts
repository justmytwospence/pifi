import type { MediaRef } from "@pifi/protocol";
import { createContext, useContext } from "react";
import type { DocRef } from "./documents";

export type InspectorTab =
  | "changes"
  | "history"
  | "files"
  | "task"
  | "extensions"
  | "pr"
  | "mcp"
  /** The session's starter and the sessions it started. */
  | "sessions"
  /** Everything this session offers, as one searchable list. */
  | "tools"
  /** Model, effort and context. */
  | "model"
  /** What Pi has queued and running on the host. */
  | "jobs"
  | `adapter:${string}`;

/** Cross-pane wiring inside one session view. */
export interface CodeViewContext {
  /** Phone width: sheets instead of popovers, larger rows. */
  mobile: boolean;
  /** Open a workspace file in the reader. */
  openFile?: (path: string) => void;
  /** Open a file or a diff in the reader; `pin` keeps its tab instead of letting the next one replace it. */
  openDocument?: (ref: DocRef, opts?: { pin?: boolean }) => void;
  /** Open a transcript image: a viewer tab with a fine pointer, the full-screen lightbox on touch. */
  openImage?: (media: MediaRef) => void;
  /** Show a folder in the Files tree. */
  revealInFiles?: (dir: string) => void;
  /** Show one of the session's views in the reader. */
  openInspector?: (tab: InspectorTab) => void;
  /** Show the steps of a run (a folded turn, by its key) in the reader. */
  showSteps?: (key: string) => void;
  /** The run whose steps the reader shows, if any. */
  stepsKey?: string | null;
  /** Where the steps reader draws (the workspace's secondary region), when it is open. */
  stepsTarget?: HTMLElement | null;
  /** Close the steps reader. */
  closeSteps?: () => void;
}

export const CodeContext = createContext<CodeViewContext>({ mobile: false });
export const useCodeContext = () => useContext(CodeContext);
