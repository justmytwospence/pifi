import type { Session } from "@switchyard/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "./api";

const PAGE = 50;

interface Archived {
  sessions: Record<string, Session>;
  loading: boolean;
  error: string | null;
  more: boolean;
  loadMore(): void;
}

/**
 * Archived sessions, fetched on demand (the snapshot leaves them out) in pages of 50, newest
 * first, and searched by the server. Each is also put in the sync store so opening one works.
 */
export function useArchivedSessions(enabled: boolean, query: string): Archived {
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const oldest = useRef<string | undefined>(undefined);
  const ctrl = useRef<AbortController | null>(null);
  const trimmed = query.trim();

  const fetchPage = useCallback(
    (before: string | undefined, replace: boolean) => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      setLoading(true);
      setError(null);
      codeApi.listArchived({ query: trimmed, before, limit: PAGE }, c.signal).then(
        (page) => {
          if (c.signal.aborted) return;
          for (const s of page) useSyncStore.getState().upsertSessionIfMissing(s);
          setSessions((cur) => ({
            ...(replace ? {} : cur),
            ...Object.fromEntries(page.map((s) => [s.id, s])),
          }));
          oldest.current = page.at(-1)?.lastActivityAt ?? before;
          setMore(page.length === PAGE);
          setLoading(false);
        },
        (e) => {
          if (c.signal.aborted) return;
          setError(errorMessage(e));
          setLoading(false);
        },
      );
    },
    [trimmed],
  );

  useEffect(() => {
    if (!enabled) {
      ctrl.current?.abort();
      setSessions({});
      setMore(false);
      setLoading(false);
      setError(null);
      oldest.current = undefined;
      return;
    }
    const timer = setTimeout(() => fetchPage(undefined, true), trimmed ? 250 : 0);
    return () => {
      clearTimeout(timer);
      ctrl.current?.abort();
    };
  }, [enabled, trimmed, fetchPage]);

  const loadMore = useCallback(() => {
    if (oldest.current) fetchPage(oldest.current, false);
  }, [fetchPage]);

  return { sessions, loading, error, more, loadMore };
}
