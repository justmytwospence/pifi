import { issueBranchSet, issueLookup, sessionFeedPath, sessionInScope } from "@pifi/protocol";
import {
  ArchiveRestore,
  Bell,
  CircleDot,
  Compass,
  EyeOff,
  Keyboard,
  type LucideIcon,
  MessagesSquare,
  Plus,
} from "lucide-react";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { DESTINATIONS } from "../../app/navigation";
import { BACK_STATE } from "../../app/useBackTo";
import { REVIEW_STATUS, sessionRuntimeStatus, TASK_STATUS } from "../../components/ui/StatusChip";
import { toast } from "../../components/ui/Toast";
import { shell } from "../../native/native";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { statusBucket } from "../code/model";
import { newConversation } from "../desk/api";
import { githubRepository, issueInventory, repositoryInventory } from "../discovery/model";
import { loadedRepositoryIssues, useRepositoryIssueCache } from "../discovery/useIssueInventory";
import { useSessionFeeds } from "../feeds/store";
import { runAction } from "../keymap/runAction";
import { useSelectedScope } from "../scopes/selection";
import { SECTIONS } from "../settings/shared";
import { type PaletteItem, SHARING_NOTE, usePalette } from "./registry";

/** Palette items for every session, task, project, host, settings section and global action. */
export function useGlobalItems(): PaletteItem[] {
  const navigate = useNavigate();
  const sessions = useSyncStore((s) => s.sessions);
  const tasks = useSyncStore((s) => s.tasks);
  const projects = useSyncStore((s) => s.projects);
  const hosts = useSyncStore((s) => s.hosts);
  const workspaces = useSyncStore((s) => s.workspaces);
  const issues = useSyncStore((s) => s.issues);
  const scopes = useSyncStore((s) => s.scopes);
  const [scopeId] = useSelectedScope();
  const repoCache = useRepositoryIssueCache();
  const feeds = useSessionFeeds();
  return useMemo(() => {
    const issueList = Object.values(issues);
    const issueOf = issueLookup(issueList);
    const scope = (scopeId ? scopes[scopeId] : null) ?? null;
    const issueSet = scope ? issueBranchSet(scope, issueList) : null;
    const go = (path: string, state?: unknown) => () => navigate(path, { state });
    const items: PaletteItem[] = [];
    const discoveryInput = { projects, issues, workspaces, sessions, scopes };
    const options = { scope, projectId: null, query: "", subset: "all", sort: "number" } as const;
    const repoRows = loadedRepositoryIssues(repoCache, projects);
    for (const item of [
      ...issueInventory(discoveryInput, options, repoRows),
      ...repositoryInventory(discoveryInput, options, repoRows),
    ]) {
      items.push({
        id: `issue:${item.id}`,
        title: `#${item.issue.number} ${item.issue.title}`,
        subtitle: `${item.issue.repository} · ${item.origin}`,
        keywords: [item.issue.repository, item.projectName, item.origin, String(item.issue.number)],
        group: "Issues",
        icon: CircleDot,
        ...(item.projectName ? { project: item.projectName } : {}),
        run: go("/code", { newSession: true, mode: "issue", issue: item.locator }),
      });
    }
    for (const s of Object.values(sessions)) {
      if (s.archivedAt || s.role === "overseer") continue;
      const project = s.projectId ? projects[s.projectId]?.name : undefined;
      const runtime = sessionRuntimeStatus(s);
      const outside =
        scope && !sessionInScope(scope, s, workspaces, issueSet)
          ? `not in ${scope.name}`
          : undefined;
      items.push({
        sessionId: s.id,
        ...(outside ? { outside } : {}),
        ...(project ? { project } : {}),
        // As in the session list: interrupted reads like stopped, finished work awaits review.
        status:
          statusBucket(s, false) === "review"
            ? REVIEW_STATUS
            : s.runtime === "interrupted"
              ? { ...runtime, tone: "neutral" }
              : runtime,
        id: s.id,
        title: s.title,
        subtitle:
          [
            project,
            (() => {
              const issue = issueOf(s.workspaceId ? workspaces[s.workspaceId] : null);
              return issue ? `#${issue.number}` : undefined;
            })(),
            outside,
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
        group: "Sessions",
        activityAt: s.lastActivityAt,
        run: () => {
          useSyncStore.getState().warmTranscript(s.id);
          go(`/code/${encodeURIComponent(s.id)}`, BACK_STATE)();
        },
      });
    }
    // Sessions other runtimes own: their PiFi page, which opens them where they run.
    for (const feed of feeds) {
      const hostName = hosts[feed.hostId]?.name ?? "a host";
      for (const r of feed.rows) {
        items.push({
          id: `feed:${feed.hostId}:${feed.sourceId}:${r.id}`,
          title: r.title,
          subtitle: `${feed.label} on ${hostName}`,
          group: "Sessions",
          keywords: [feed.label],
          activityAt: new Date(r.touchedAt).toISOString(),
          run: go(sessionFeedPath(feed.hostId, feed.sourceId, r.id), BACK_STATE),
        });
      }
    }
    for (const t of Object.values(tasks)) {
      items.push({
        id: `task:${t.id}`,
        title: t.title,
        group: "Tasks",
        ...(t.projectId && projects[t.projectId] ? { project: projects[t.projectId]!.name } : {}),
        status: TASK_STATUS[t.state],
        activityAt: t.lastActivityAt,
        run: go(`/tasks/${encodeURIComponent(t.id)}`),
      });
    }
    for (const p of Object.values(projects)) {
      items.push({
        id: `project:${p.id}`,
        title: p.name,
        group: "Projects",
        project: p.name,
        run: go(`/settings/projects/${encodeURIComponent(p.id)}`),
      });
      const repository = githubRepository(p);
      if (repository)
        items.push({
          id: `repository-issues:${p.id}`,
          title: `Browse repository issues in ${p.name}`,
          subtitle: repository,
          keywords: [repository, "open issues"],
          group: "Projects",
          icon: CircleDot,
          project: p.name,
          run: go("/code", {
            newSession: true,
            mode: "issue",
            projectId: p.id,
            browseRepository: true,
          }),
        });
    }
    for (const h of Object.values(hosts)) {
      if (h.revokedAt) continue;
      items.push({
        id: `host:${h.id}`,
        title: h.name,
        group: "Hosts",
        run: go(`/settings/hosts/${encodeURIComponent(h.id)}`),
      });
    }
    for (const sec of SECTIONS) {
      items.push({
        id: `settings:${sec.path}`,
        title: sec.label,
        subtitle: sec.description,
        group: "Settings",
        icon: sec.icon,
        run: go(`/settings/${sec.path}`),
      });
    }
    const action = (
      id: string,
      title: string,
      run: () => void,
      shortcut?: PaletteItem["shortcut"],
      icon?: LucideIcon,
    ) => items.push({ id: `action:${id}`, title, group: "Actions", run, shortcut, icon });
    action(
      "new",
      "New session",
      go("/code", { newSession: true, mode: "prompt" }),
      "session.new",
      Plus,
    );
    action("code", "Go to Sessions", go("/code"), "go.code", DESTINATIONS.code.icon);
    action("board", "Go to Board", go("/board"), "go.board", DESTINATIONS.board.icon);
    action(
      "attention",
      "Go to Attention",
      go("/attention"),
      "go.attention",
      DESTINATIONS.attention.icon,
    );
    action("ask", `Go to ${ASK_LABEL}`, go("/ask"), undefined, DESTINATIONS.ask.icon);
    action(
      "ask-new",
      `New ${ASK_LABEL} conversation`,
      () =>
        void newConversation().then(
          () => navigate("/ask"),
          (e) => toast.error(errorMessage(e)),
        ),
      undefined,
      Compass,
    );
    action("tasks", "Go to Tasks", go("/tasks"), undefined, DESTINATIONS.tasks.icon);
    action("queue", "Go to Queue", go("/queue"), undefined, DESTINATIONS.queue.icon);
    action(
      "automations",
      "Go to Automations",
      go("/automations"),
      undefined,
      DESTINATIONS.automations.icon,
    );
    action(
      "settings",
      "Go to Settings",
      go("/settings"),
      "go.settings",
      DESTINATIONS.settings.icon,
    );
    action("automation-activity", "Go to Automation activity", go("/automations/activity"));
    action("time", "Go to Time", go("/time"), "go.time", DESTINATIONS.time.icon);
    action(
      "sessions",
      "Go to session…",
      () => usePalette.getState().openSessions(),
      "session.switch",
      MessagesSquare,
    );
    // The app draws its own bars and lists around the page, which the page cannot mask.
    if (shell() !== "native")
      items.push({
        id: "action:hide-names",
        title: "Hide names for sharing",
        subtitle: SHARING_NOTE,
        group: "Actions",
        icon: EyeOff,
        run: () => usePalette.getState().setSharing(true),
      });
    action(
      "next-attention",
      "Next session that needs you",
      () => {
        runAction("session.nextAttention", { navigate, target: null });
      },
      "session.nextAttention",
      Bell,
    );
    action(
      "reopen-archived",
      "Reopen last archived session",
      () => {
        runAction("session.reopenArchived", { navigate, target: null });
      },
      "session.reopenArchived",
      ArchiveRestore,
    );
    action(
      "keyboard-help",
      "Keyboard shortcuts",
      () => usePalette.getState().setHelpOpen(true),
      "app.help",
      Keyboard,
    );
    return items;
  }, [
    navigate,
    sessions,
    tasks,
    projects,
    hosts,
    workspaces,
    issues,
    scopes,
    scopeId,
    repoCache,
    feeds,
  ]);
}
