import type { WorkspaceTools } from "@pifi/protocol";
import { useCallback, useEffect, useState } from "react";
import { codeApi } from "./api";
import type { SessionContext } from "./hooks";

const NONE: WorkspaceTools = { search: false, edit: false, actions: false };

/**
 * What this workspace's host can do for it (search contents, save files, run named commands),
 * asked once per workspace and connection. Null while it is not known. `recheck` asks again, for
 * a host that turned out not to support what it said it did.
 */
export function useWorkspaceTools(ctx: SessionContext): {
  tools: WorkspaceTools | null;
  recheck: () => void;
} {
  const wsId = ctx.workspace?.id ?? null;
  const connected = ctx.link === "connected";
  const [nonce, setNonce] = useState(0);
  const [known, setKnown] = useState<{ ws: string; tools: WorkspaceTools } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce asks again
  useEffect(() => {
    setKnown(null);
    if (!wsId || !connected) return;
    const ac = new AbortController();
    codeApi.tools(wsId, ac.signal).then(
      (tools) => setKnown({ ws: wsId, tools }),
      // An older coordinator answers 404: it has none of them.
      () => {
        if (!ac.signal.aborted) setKnown({ ws: wsId, tools: NONE });
      },
    );
    return () => ac.abort();
  }, [wsId, connected, nonce]);
  const recheck = useCallback(() => setNonce((n) => n + 1), []);
  return { tools: known && known.ws === wsId ? known.tools : null, recheck };
}
