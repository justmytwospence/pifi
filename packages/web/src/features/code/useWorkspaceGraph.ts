import type { GraphResult, GraphScope } from "@pifi/protocol";
import { useCallback, useEffect, useState } from "react";
import { isApiError } from "../../sync/api";
import { codeApi } from "./api";
import type { SessionContext } from "./hooks";

/**
 * The workspace's commit graph. Fetches while `active`, again when the workspace changes (a Git
 * state event) and on request; keeps the last graph while refetching.
 */
export function useWorkspaceGraph(
  ctx: SessionContext,
  scope: GraphScope,
  limit: number,
  active: boolean,
  /** Only commits that touch this workspace-relative file. */
  file?: string,
): {
  graph: GraphResult | null;
  loading: boolean;
  unsupported: boolean;
  error: unknown;
  refresh: () => void;
} {
  const wsId = ctx.workspace?.id ?? null;
  const connected = ctx.link === "connected";
  const updatedAt = active ? (ctx.workspace?.updatedAt ?? null) : null;
  const [graph, setGraph] = useState<GraphResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce and updatedAt trigger a refetch
  useEffect(() => {
    if (!wsId || !connected || !active) return;
    const ac = new AbortController();
    setLoading(true);
    codeApi
      .graph(wsId, { scope, limit, ...(file ? { file } : {}) }, ac.signal)
      .then((r) => {
        setGraph(r);
        setUnsupported(false);
        setError(null);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        if (isApiError(e, "unsupported_capability")) setUnsupported(true);
        else setError(e);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [wsId, connected, scope, active, limit, nonce, updatedAt, file]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear when the workspace or scope changes
  useEffect(() => {
    setGraph(null);
    setUnsupported(false);
    setError(null);
  }, [wsId, scope, file]);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { graph, loading, unsupported, error, refresh };
}
