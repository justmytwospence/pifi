import type { SlashCommand } from "@pifi/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { codeApi } from "./api";

const CACHE = new Map<string, { at: number; generation?: string; commands: SlashCommand[] }>();
const STALE_MS = 30_000;
const NONE: SlashCommand[] = [];

/** Pi's slash commands for a session, cached for 30 s and dropped when its extensions reload. */
export function useSessionCommands(
  sessionId: string,
  enabled: boolean,
  adapterGeneration?: string,
): { commands: SlashCommand[]; loading: boolean; error: unknown; refresh: () => void } {
  const key = JSON.stringify([sessionId, adapterGeneration]);
  const [state, setState] = useState<{ key: string; commands: SlashCommand[] }>(() => {
    const cached = CACHE.get(sessionId);
    return {
      key,
      commands: cached && cached.generation === adapterGeneration ? cached.commands : NONE,
    };
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(
    (force = false) => {
      // Per-session state first: never show another session's commands, loading flag or error.
      const cached = CACHE.get(sessionId);
      const hit = cached?.generation === adapterGeneration ? cached : undefined;
      setState({ key, commands: hit?.commands ?? NONE });
      setError(null);
      setLoading(false);
      abort.current?.abort();
      if (!enabled) return;
      if (!force && hit && Date.now() - hit.at < STALE_MS) return;
      const ac = new AbortController();
      abort.current = ac;
      setLoading(true);
      codeApi
        .commands(sessionId, ac.signal)
        .then((r) => {
          if (ac.signal.aborted) return;
          CACHE.set(sessionId, {
            at: Date.now(),
            generation: adapterGeneration,
            commands: r.commands,
          });
          setState({ key, commands: r.commands });
        })
        .catch((e) => {
          if (!ac.signal.aborted) setError(e);
        })
        .finally(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    },
    [sessionId, enabled, adapterGeneration, key],
  );

  useEffect(() => {
    load();
    return () => abort.current?.abort();
  }, [load]);

  // A reload may publish its new generation before the HTTP confirmation reaches the composer.
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const refresh = useCallback(() => latestLoad.current(true), []);
  // Until the load for a new session or generation runs, the old list must not be pickable.
  const commands = state.key === key ? state.commands : NONE;
  return { commands, loading, error, refresh };
}
