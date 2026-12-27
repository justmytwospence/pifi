import type { ActionEffects, ActionOutcome, Panel } from "@pifi/protocol";
import { useCallback, useRef, useState } from "react";
import { toast } from "../../components/ui/Toast";
import { appendDraft, readDraft, replaceDraft } from "../../drafts";
import { errorMessage } from "../../sync/api";
import { contributionsForSession, useSyncStore } from "../../sync/store";
import { adapterTabId } from "./adapterIdentity";
import { type AdapterActionResult, codeApi } from "./api";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";

/**
 * Show what an action reported (`adapter.ui.v4`) as a toast. Returns the outcome when it was an
 * error, so the caller can skip the action's client-side effects.
 */
export function toastOutcome(result: AdapterActionResult | null | undefined): ActionOutcome | null {
  const outcome = result?.result?.outcome;
  if (!outcome?.message) return outcome?.tone === "error" ? outcome : null;
  if (outcome.tone === "error") toast.error(outcome.message);
  else if (outcome.tone === "success") toast.success(outcome.message);
  else toast.info(outcome.message);
  return outcome.tone === "error" ? outcome : null;
}

/**
 * Runs an adapter action and, once it succeeded, what the action asks of this client
 * (`adapter.ui.v3`): add text to the draft, take the draft, open one of the adapter's panels.
 * The action itself always reaches the adapter, which stays the authority.
 */
export function useAdapterActionRunner(ctx: SessionContext) {
  const { openInspector } = useCodeContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionId = ctx.session.id;
  const running = useRef(new Set<string>());
  const run = useCallback(
    async (
      panel: Panel,
      actionId: string,
      effects?: ActionEffects,
      payload?: unknown,
    ): Promise<boolean> => {
      // A selection made before the extensions reloaded must not reach the new ones.
      const generation = useSyncStore.getState().sessions[sessionId]?.adapterGeneration;
      if (
        panel.adapterGeneration !== undefined &&
        generation !== undefined &&
        panel.adapterGeneration !== generation
      ) {
        toast.error("This extension view changed. Reopen it before trying again.");
        return false;
      }
      // A second click or key press while it runs does not run it twice.
      const key = JSON.stringify([sessionId, panel.adapterId, actionId]);
      if (running.current.has(key)) return false;
      running.current.add(key);
      setBusy(true);
      setError(null);
      try {
        let body = payload;
        let taken: string | null = null;
        if (effects?.takeDraft) {
          taken = readDraft(sessionId);
          if (taken.trim() === "") {
            toast.info("The draft is empty");
            return false;
          }
          body = { draft: taken };
        }
        const result = await codeApi.adapterAction(
          sessionId,
          panel.adapterId,
          actionId,
          body,
          panel.adapterGeneration,
        );
        if (toastOutcome(result)) return false;
        if (effects?.insert) appendDraft(sessionId, effects.insert);
        // Only the text that was taken: what was typed while the action ran stays.
        if (taken !== null && readDraft(sessionId) === taken) replaceDraft(sessionId, "");
        if (effects?.openPanel) {
          // Read when the action finishes: the adapter may have published the panel meanwhile.
          const target = contributionsForSession(useSyncStore.getState().panels, sessionId).find(
            (p) =>
              p.adapterId === panel.adapterId &&
              p.contribution?.id === effects.openPanel &&
              p.contribution?.placement === "session.panel",
          );
          if (target) openInspector?.(adapterTabId(target));
        }
        return true;
      } catch (e) {
        setError(errorMessage(e));
        return false;
      } finally {
        running.current.delete(key);
        setBusy(false);
      }
    },
    [sessionId, openInspector],
  );
  return { busy, error, run };
}
