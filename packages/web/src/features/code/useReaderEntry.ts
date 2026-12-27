import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { shell } from "../../native/native";
import { isReaderEntry, READER_STATE } from "./sessionLayout";

export interface ReaderEntryOptions {
  /** A phone: what is read covers the conversation, so Back must return to it. */
  phone: boolean;
  /** Something covers the conversation (the reader, the terminal). */
  open: boolean;
  /** One step back towards the conversation; true while something still covers it. */
  stepBack: () => boolean;
  /** Show again what was put away (the browser's Forward); false when there is nothing. */
  reopen: () => boolean;
}

/**
 * The phone's reader as one history entry over the conversation, so the system's Back leaves the
 * reader a step at a time and then the session. What a link opened (`?tab=`) has no conversation
 * entry under it: Back leaves the session, and closing it drops the tab from the address. The iOS
 * app's stack owns its back gesture, so there nothing is pushed. Returns what a Back button does.
 */
export function useReaderEntry({ phone, open, stepBack, reopen }: ReaderEntryOptions): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  const enabled = phone && shell() !== "native";
  const marked = isReaderEntry(location.state);
  const linked = new URLSearchParams(location.search).has("tab");
  const here = location.pathname + location.search;
  const push = () =>
    navigate(here, {
      state: { ...((location.state as object | null) ?? {}), ...READER_STATE },
    });
  const was = useRef(marked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the entry and the reader only
  useEffect(() => {
    const before = was.current;
    was.current = marked;
    if (!enabled) return;
    if (marked) {
      // Closed from the page: its entry goes. Reached by Forward: what it showed comes back.
      if (!open && (before || !reopen())) navigate(-1);
      return;
    }
    if (!open) return;
    if (before) {
      if (stepBack()) push();
    } else if (!linked) push();
  }, [enabled, marked, open]);

  return () => {
    const covered = stepBack();
    if (!covered && linked && !marked) {
      const search = new URLSearchParams(location.search);
      search.delete("tab");
      const rest = search.toString();
      navigate(location.pathname + (rest ? `?${rest}` : ""), {
        replace: true,
        state: location.state,
      });
    }
  };
}
