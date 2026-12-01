import { type NoticeSources, waitingNotices } from "@switchyard/protocol";
import { useEffect } from "react";
import { setAppBadge } from "../push";
import { useSyncStore } from "../sync/store";

/** Show how many sessions are waiting on you on the installed app's icon. */
export function useAppBadge(): void {
  const count = useSyncStore((s) => {
    const src: NoticeSources = {
      attention: Object.values(s.attention),
      sessions: Object.values(s.sessions),
      session: (id) => s.sessions[id],
      task: (id) => s.tasks[id],
      project: (id) => s.projects[id],
    };
    return waitingNotices(src).length;
  });
  useEffect(() => setAppBadge(count), [count]);
}
