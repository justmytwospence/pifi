import { type Notice, type NoticeSources, waitingNotices } from "@pifi/protocol";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "../components/ui/Toast";
import { inApp, viewingSession } from "../presence";
import { setAppBadge } from "../push";
import { type SyncStore, useSyncStore } from "../sync/store";

type Sources = Pick<SyncStore, "attention" | "sessions" | "tasks" | "projects">;

function notices(s: Sources): Notice[] {
  const src: NoticeSources = {
    attention: Object.values(s.attention),
    sessions: Object.values(s.sessions),
    session: (id) => s.sessions[id],
    task: (id) => s.tasks[id],
    project: (id) => s.projects[id],
  };
  return waitingNotices(src);
}

/**
 * What is waiting on you, from the app: the count on the installed app's icon, and a quiet toast
 * when something new needs you while you are in the app. The coordinator sends no notification
 * to a device whose app is focused, so this toast is the only alert there; it skips the session
 * already on screen.
 */
export function useAppBadge(open: (url: string) => void): void {
  const attention = useSyncStore((s) => s.attention);
  const sessions = useSyncStore((s) => s.sessions);
  const tasks = useSyncStore((s) => s.tasks);
  const projects = useSyncStore((s) => s.projects);
  const list = useMemo(
    () => notices({ attention, sessions, tasks, projects }),
    [attention, sessions, tasks, projects],
  );
  const synced = useSyncStore((s) => s.synced);
  const count = list.length;
  useEffect(() => setAppBadge(count), [count]);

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
