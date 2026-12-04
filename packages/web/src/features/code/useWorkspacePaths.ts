import { useEffect, useState } from "react";
import { isApiError } from "../../sync/api";
import { codeApi } from "./api";
import type { SessionContext } from "./hooks";

/**
 * Every file of the workspace (the host's index), fetched the first time it is `wanted` and again
 * when the workspace changes while it is.
 */
export function useWorkspacePaths(
  ctx: SessionContext,
  wanted: boolean,
): {
  paths: string[] | null;
  truncated: boolean;
  loading: boolean;
  unsupported: boolean;
} {
  const wsId = ctx.workspace?.id ?? null;
  const connected = ctx.link === "connected";
  const key = wanted ? (ctx.workspace?.updatedAt ?? null) : null;
  const [state, setState] = useState<{ ws: string; paths: string[]; truncated: boolean } | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: key refetches after a change
  useEffect(() => {
    if (!wsId || !connected || !wanted || unsupported) return;
    const ac = new AbortController();
    setLoading(true);
    codeApi
      .paths(wsId, ac.signal)
      .then((r) => setState({ ws: wsId, paths: r.paths, truncated: r.truncated }))
      .catch((e) => {
        if (!ac.signal.aborted && isApiError(e, "unsupported_capability")) setUnsupported(true);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [wsId, connected, wanted, key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another workspace starts over
  useEffect(() => setUnsupported(false), [wsId]);
  const mine = state && state.ws === wsId ? state : null;
  return {
    paths: mine?.paths ?? null,
    truncated: mine?.truncated ?? false,
    loading,
    unsupported,
  };
}
