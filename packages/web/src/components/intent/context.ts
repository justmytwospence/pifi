import type { ActionEffects, InteractionResponse } from "@pifi/protocol";
import { createContext, type ReactNode, useContext } from "react";

/** Handlers available to a rendered UINode tree. */
export interface IntentHandlers {
  /** Interaction context: form submit, confirm, cancel and action buttons respond here. */
  onRespond?: (response: InteractionResponse) => void;
  /** Panel/tool-card context: `actions` buttons call this when there is no `onRespond`. */
  onAction?: (actionId: string, effects?: ActionEffects) => void;
  /** Log nodes read the tail of their file through this (`adapter.ui.v3`); without it they show the path. */
  readLog?: (path: string) => Promise<{ text: string; truncated: boolean; missing: boolean }>;
  /** File refs call this when provided (e.g. open in the inspector); otherwise render as text. */
  onOpenFile?: (path: string) => void;
  /** A response is in flight: inputs stay visible, buttons show busy. */
  busy?: boolean;
  /** Read-only (already answered, expired, read-only session). */
  disabled?: boolean;
  /** Rendered in the request dock, whose header already shows this title. */
  dock?: {
    title: string;
    /** The dialog is a question: number keys 1 to 9 pick an option. Never set for an approval. */
    keys?: boolean;
    /** Half-height dock: long option descriptions fold to two lines until chosen. */
    dense?: boolean;
    /** The form fills a bounded box: its question scrolls, its steps and buttons never do. */
    fitForm?: boolean;
    /** Delivery status or failure, shown between the question and the buttons (`fitForm`). */
    feedback?: ReactNode;
  };
}

export const IntentContext = createContext<IntentHandlers>({});
export const useIntent = () => useContext(IntentContext);
