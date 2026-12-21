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
  | `adapter:${string}`;

/** Cross-pane wiring inside one session view. */
export interface CodeViewContext {
  /** Mobile presentation (collapsed tool output, sheets). */
  mobile: boolean;
  /** Open a workspace file in the viewer (the main pane). */
  openFile?: (path: string) => void;
  /** Open a file or a diff in the viewer; `pin` keeps its tab instead of letting the next one replace it. */
  openDocument?: (ref: DocRef, opts?: { pin?: boolean }) => void;
  /** Open a transcript image: a viewer tab with a fine pointer, the full-screen lightbox on touch. */
  openImage?: (media: MediaRef) => void;
  /** Show a folder in the inspector's Files tree. */
  revealInFiles?: (dir: string) => void;
  /** Show an inspector tab (opening the drawer on compact). */
  openInspector?: (tab: InspectorTab) => void;
  /** Show the steps of a run (a folded turn, by its key) in the workspace's reader. */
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
