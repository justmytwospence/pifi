import { iconBadgeCount, noticeCounts } from "@pifi/protocol";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "../components/ui/Toast";
import { inApp, viewingSession } from "../presence";
import { refreshPushSubscription, setAppBadge } from "../push";
import { useWaitingNotices } from "../sync/notices";
import { useSyncStore } from "../sync/store";

/**
 * What is waiting on you, from the app: the count of sessions that need a look (`iconBadgeCount`)
 * on the installed app's icon,
 * and a quiet toast when something new needs you while you are in the app. The coordinator sends
 * no notification to a device whose app is focused, so this toast is the only alert there; it
 * skips the session already on screen. The icon is written only from live state (never the offline
 * cache), and again whenever the app returns or the service worker has written it, so a number
 * set while the app slept cannot outlive the next look at it.
 *
 * The same two moments (back in the foreground, connection recovered) re-register a granted push
 * subscription.
 */
export function useAppBadge(open: (url: string) => void): void {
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

  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!synced) return;
    const ids = new Set(list.map((n) => n.id));
    const before = known.current;
    known.current = ids;
    // The first synced state is what was already waiting: nothing to announce.
    if (!before || !inApp()) return;
    for (const n of list) {
      if (before.has(n.id) || (n.sessionId && n.sessionId === viewingSession())) continue;
      if (n.kind === "cache_expiring") continue;
      toast.info(`${n.title}: ${n.body}`, { label: "Open", onClick: () => open(n.url) });
    }
  }, [list, synced, open]);
}
