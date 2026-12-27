import { iconBadgeCount, noticeCounts } from "@pifi/protocol";
import { useEffect, useMemo, useRef } from "react";
import { refreshPushSubscription, setAppBadge } from "../push";
import { useWaitingNotices } from "../sync/notices";
import { useSyncStore } from "../sync/store";

/**
 * The Sessions list and badges announce new waits without covering active controls with a toast.
 * The icon is written only from live state (never the offline
 * cache), and again whenever the app returns or the service worker has written it, so a number
 * set while the app slept cannot outlive the next look at it.
 *
 * The same two moments (back in the foreground, connection recovered) re-register a granted push
 * subscription.
 */
export function useAppBadge(): void {
  const list = useWaitingNotices();
  const synced = useSyncStore((s) => s.synced);
  const live = useSyncStore((s) => s.connection.state === "live");
  const badge = useMemo(() => iconBadgeCount(noticeCounts(list)), [list]);
  const current = useRef<number | null>(null);
  current.current = synced && live ? badge : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `current` already holds the value
  useEffect(() => {
    if (current.current !== null) setAppBadge(current.current);
  }, [badge, synced, live]);
  useEffect(() => {
    const reassert = () => {
      if (document.visibilityState === "visible" && current.current !== null) {
        setAppBadge(current.current);
      }
    };
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === "badge-applied") reassert();
    };
    document.addEventListener("visibilitychange", reassert);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      document.removeEventListener("visibilitychange", reassert);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
  }, []);

  useEffect(() => {
    if (live) void refreshPushSubscription();
  }, [live]);
  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState === "visible") void refreshPushSubscription();
    };
    document.addEventListener("visibilitychange", revalidate);
    return () => document.removeEventListener("visibilitychange", revalidate);
  }, []);
}
