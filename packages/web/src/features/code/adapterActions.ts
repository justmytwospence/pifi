import type { ActionEffects, Panel } from "@pifi/protocol";
import { useCallback, useState } from "react";
import { appendDraft, readDraft, replaceDraft } from "../../drafts";
import { errorMessage } from "../../sync/api";
import { contributionsForSession, useSyncStore } from "../../sync/store";
import { adapterTabId } from "./adapterIdentity";
import { codeApi } from "./api";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";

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
  const run = useCallback(
    async (
      panel: Panel,
      actionId: string,
      effects?: ActionEffects,
      payload?: unknown,
    ): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        let body = payload;
        if (effects?.takeDraft) {
          const draft = readDraft(sessionId);
          if (draft.trim() === "") return false;
          body = { draft };
        }
        await codeApi.adapterAction(
          sessionId,
          panel.adapterId,
          actionId,
          body,
          panel.adapterGeneration,
        );
        if (effects?.insert) appendDraft(sessionId, effects.insert);
        if (effects?.takeDraft) replaceDraft(sessionId, "");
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
        setBusy(false);
      }
    },
    [sessionId, openInspector],
  );
  return { busy, error, run };
}
