import type { Session } from "@pifi/protocol";
import { useMemo } from "react";
import { useSyncStore } from "../../sync/store";
import {
  type SessionName,
  type SessionPlace,
  sessionNames,
  sessionPlace,
  sessionTitleFallback,
} from "./model";
import { useSelectedScope } from "./scopes";

/** A session's issue and its place in the selected scope. */
export function useSessionPlace(session: Session): SessionPlace {
  const sessions = useSyncStore((s) => s.sessions);
  const workspaces = useSyncStore((s) => s.workspaces);
  const issues = useSyncStore((s) => s.issues);
  const scopes = useSyncStore((s) => s.scopes);
  const [selected] = useSelectedScope();
  const scope = (selected ? scopes[selected] : null) ?? null;
  return useMemo(
    () => sessionPlace({ session, sessions, workspaces, issues: Object.values(issues), scope }),
    [session, sessions, workspaces, issues, scope],
  );
}

export function useSessionName(session: Session): SessionName {
  const sessions = useSyncStore((s) => s.sessions);
  const projects = useSyncStore((s) => s.projects);
  const workspaces = useSyncStore((s) => s.workspaces);
  return useMemo(
    () =>
      sessionNames({ sessions, projects, workspaces }).get(session.id) ??
      sessionTitleFallback(session),
    [sessions, projects, workspaces, session],
  );
}
