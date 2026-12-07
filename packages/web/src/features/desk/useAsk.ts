import { useCallback, useState } from "react";
import { toast } from "../../components/ui/Toast";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "../code/api";
import type { DeskAsk } from "./answer";
import { ensureDeskSession } from "./api";

/**
 * Put a question to Ask PiFi and remember where its answer starts in the thread. The palette and
 * the corner panel both use it, so there is one way to ask.
 */
export function useAskPifi(): {
  answer: DeskAsk | null;
  ask(text: string, question: string, context: string | null): Promise<boolean>;
  reset(): void;
} {
  const [answer, setAnswer] = useState<DeskAsk | null>(null);
  const ask = useCallback(async (text: string, question: string, context: string | null) => {
    try {
      const id = await ensureDeskSession();
      await useSyncStore.getState().loadTranscript(id);
      const items = useSyncStore.getState().transcripts[id]?.items ?? [];
      const since = items.reduce((max, i) => Math.max(max, i.order), -1);
      const busy = useSyncStore.getState().sessions[id]?.runtime === "running";
      await codeApi.prompt(id, {
        text,
        mode: busy ? "followUp" : "prompt",
        clientMessageId: `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      });
      setAnswer({ sessionId: id, question, context, since });
      return true;
    } catch (e) {
      toast.error(`Not sent: ${errorMessage(e)}`);
      return false;
    }
  }, []);
  const reset = useCallback(() => setAnswer(null), []);
  return { answer, ask, reset };
}
