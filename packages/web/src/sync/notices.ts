import { type Notice, type NoticeCounts, noticeCounts, waitingNotices } from "@pifi/protocol";
import { useMemo } from "react";
import { useSyncStore } from "./store";

/** What is waiting on you, from the synced state (the notices the coordinator's pushes use). */
export function useWaitingNotices(): Notice[] {
  const attention = useSyncStore((s) => s.attention);
  const sessions = useSyncStore((s) => s.sessions);
  const tasks = useSyncStore((s) => s.tasks);
  const projects = useSyncStore((s) => s.projects);
  return useMemo(
    () =>
      waitingNotices({
        attention: Object.values(attention),
        sessions: Object.values(sessions),
        session: (id) => sessions[id],
        task: (id) => tasks[id],
        project: (id) => projects[id],
      }),
    [attention, sessions, tasks, projects],
  );
}

export function useNoticeCounts(): NoticeCounts {
  const list = useWaitingNotices();
  return useMemo(() => noticeCounts(list), [list]);
}
