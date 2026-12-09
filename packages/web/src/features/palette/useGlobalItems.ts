import { issueBranchSet, issueLookup, sessionInScope } from "@pifi/protocol";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { BACK_STATE } from "../../app/useBackTo";
import { toast } from "../../components/ui/Toast";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { newConversation } from "../desk/api";
import { githubRepository, issueInventory, repositoryInventory } from "../discovery/model";
import { loadedRepositoryIssues, useRepositoryIssueCache } from "../discovery/useIssueInventory";
import { runAction } from "../keymap/runAction";
import { useSelectedScope } from "../scopes/selection";
import { SECTIONS } from "../settings/shared";
import { type PaletteItem, usePalette } from "./registry";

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
        run: go("/code", { newSession: true, mode: "issue", issue: item.locator }),
      });
    }
    for (const s of Object.values(sessions)) {
      if (s.archivedAt || s.role === "overseer") continue;
      items.push({
        id: s.id,
        title: s.title,
        subtitle:
          [
            s.projectId ? projects[s.projectId]?.name : undefined,
            (() => {
              const issue = issueOf(s.workspaceId ? workspaces[s.workspaceId] : null);
              return issue ? `#${issue.number}` : undefined;
            })(),
            scope && !sessionInScope(scope, s, workspaces, issueSet)
              ? `not in ${scope.name}`
              : undefined,
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
        group: "Sessions",
        activityAt: s.lastActivityAt,
        run: go(`/code/${encodeURIComponent(s.id)}`, BACK_STATE),
      });
    }
    for (const t of Object.values(tasks)) {
      items.push({
        id: `task:${t.id}`,
        title: t.title,
        group: "Tasks",
        activityAt: t.lastActivityAt,
        run: go(`/tasks/${encodeURIComponent(t.id)}`),
      });
    }
    for (const p of Object.values(projects)) {
      items.push({
        id: `project:${p.id}`,
        title: p.name,
        group: "Projects",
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
        run: go(`/settings/${sec.path}`),
      });
    }
    const action = (
      id: string,
      title: string,
      run: () => void,
      shortcut?: PaletteItem["shortcut"],
    ) => items.push({ id: `action:${id}`, title, group: "Actions", run, shortcut });
    action("new", "New session", go("/code", { newSession: true, mode: "prompt" }), "session.new");
    action("code", "Go to Sessions", go("/code"), "go.code");
    action("board", "Go to Board", go("/board"), "go.board");
    action("attention", "Go to Attention", go("/attention"), "go.attention");
    action("ask", `Go to ${ASK_LABEL}`, go("/ask"));
    action(
      "ask-new",
      `New ${ASK_LABEL} conversation`,
      () =>
        void newConversation().then(
          () => navigate("/ask"),
          (e) => toast.error(errorMessage(e)),
        ),
    );
    action("tasks", "Go to Tasks", go("/tasks"));
    action("queue", "Go to Queue", go("/queue"));
    action("automations", "Go to Automations", go("/automations"));
    action("automation-activity", "Go to Automation activity", go("/automations/activity"));
    action("time", "Go to Time", go("/time"), "go.time");
    action("settings", "Go to Settings", go("/settings"), "go.settings");
    action(
      "next-attention",
      "Next session that needs you",
      () => {
        runAction("session.nextAttention", { navigate, target: null });
      },
      "session.nextAttention",
    );
    action(
      "reopen-archived",
      "Reopen last archived session",
      () => {
        runAction("session.reopenArchived", { navigate, target: null });
      },
      "session.reopenArchived",
    );
    action(
      "keyboard-help",
      "Keyboard shortcuts",
      () => usePalette.getState().setHelpOpen(true),
      "app.help",
    );
    return items;
  }, [navigate, sessions, tasks, projects, hosts, workspaces, issues, scopes, scopeId, repoCache]);
}
