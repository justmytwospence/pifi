import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { CountBadge } from "../../components/ui/Badge";
import { TabPanel, Tabs } from "../../components/ui/Tabs";
import { cn } from "../../lib/cn";
import { useContributions } from "../../sync/store";
import { INSPECTOR_TAB_EVENT } from "../palette/useGlobalShortcuts";
import { AdapterPanel } from "./AdapterPanel";
import { adapterTabId } from "./adapterIdentity";
import { ChangesTab, type WorkspaceDiff } from "./Changes";
import type { InspectorTab } from "./context";
import { ExtensionsDisclosure, Section, SessionFacts, TaskSection } from "./Details";
import { FilesTab } from "./Files";
import { HistoryTab } from "./History";
import type { SessionContext } from "./hooks";
import { hasMcp, McpView, mcpCounts } from "./Mcp";
import { GitHubStatus, PullRequest } from "./PullRequest";
import type { SessionActions } from "./SessionActions";
import type { PullRequestState } from "./usePullRequest";

export interface InspectorProps {
  ctx: SessionContext;
  github: PullRequestState;
  visible: boolean;
  actions: SessionActions;
  tab: InspectorTab;
  onTab: (t: InspectorTab) => void;
  /** The workspace's changes, shared with the viewer. */
  diff: WorkspaceDiff;
  /** A folder to show in the Files tree (from the viewer's breadcrumbs). */
  reveal: { dir: string; nonce: number } | null;
  className?: string;
  /** Hide the visible heading (the drawer has its own). */
  hideTitle?: boolean;
}

/** Inspector: Changes, History (commit graph) and Files list what to open in the viewer; Details (with the extensions) and PR. */
export function Inspector({
  ctx,
  github,
  visible,
  actions,
  tab,
  onTab,
  diff,
  reveal,
  className,
  hideTitle,
}: InspectorProps) {
  const prefix = useId();
  // `?tab=extensions` (older links) is Details with its Extensions line open.
  const shown: InspectorTab = tab === "extensions" ? "task" : tab;
  const allContributions = useContributions(ctx.session.id);
  const contributions = useMemo(
    () => allContributions.filter((p) => p.contribution?.placement === "session.panel"),
    [allContributions],
  );
  const mcp = hasMcp(ctx.session);
  const changed = ctx.workspace?.git.changedFiles ?? 0;
  const [visited, setVisited] = useState<Set<InspectorTab>>(() => new Set([shown]));
  useEffect(() => setVisited((v) => (v.has(shown) ? v : new Set(v).add(shown))), [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: discard previously mounted panes when changing sessions
  useEffect(() => setVisited(new Set(["changes"])), [ctx.session.id]);
  useEffect(() => {
    if (tab.startsWith("adapter:") && !contributions.some((p) => adapterTabId(p) === tab))
      onTab("changes");
    if (tab === "mcp" && !mcp) onTab("changes");
  }, [contributions, tab, onTab, mcp]);
  const failedChecks =
    github.snapshot?.checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").length ?? 0;
  const tabs = [
    {
      id: "changes",
      label: "Changes",
      badge: <CountBadge count={changed} label="changed files" tone="neutral" />,
    },
    { id: "history", label: "History" },
    { id: "files", label: "Files" },
    { id: "task", label: "Details" },
    ...(github.snapshot?.pullRequest
      ? [
          {
            id: "pr",
            label: "PR",
            badge: <CountBadge count={failedChecks} label="failed checks" tone="danger" />,
          },
        ]
      : []),
    ...(mcp
      ? [
          {
            id: "mcp",
            label: "MCP",
            badge: (
              <CountBadge
                count={ctx.session.mcp ? mcpCounts(ctx.session.mcp).down : 0}
                label="MCP servers down"
                tone="warning"
              />
            ),
          },
        ]
      : []),
    ...contributions.map((p) => ({ id: adapterTabId(p), label: p.title })),
  ];
  const tabIds = tabs.map((t) => t.id).join("\n");
  // Alt+] and Alt+[ step through the tabs while the inspector is shown.
  useEffect(() => {
    if (!visible) return;
    const step = (e: Event) => {
      const ids = tabIds.split("\n");
      const delta = (e as CustomEvent<number>).detail;
      const i = ids.indexOf(shown);
      onTab(ids[(i + delta + ids.length) % ids.length] as InspectorTab);
    };
    window.addEventListener(INSPECTOR_TAB_EVENT, step);
    return () => window.removeEventListener(INSPECTOR_TAB_EVENT, step);
  }, [visible, tabIds, shown, onTab]);
  const panes: { id: InspectorTab; body: ReactNode; flush?: boolean }[] = [
    { id: "changes", body: <ChangesTab ctx={ctx} diff={diff} /> },
    { id: "history", body: <HistoryTab ctx={ctx} active={visible && shown === "history"} /> },
    { id: "files", body: <FilesTab ctx={ctx} diff={diff} reveal={reveal} />, flush: true },
    {
      id: "task",
      body: (
        <div className="flex flex-col gap-4">
          <Section title="Session">
            <SessionFacts ctx={ctx} />
          </Section>
          <GitHubStatus ctx={ctx} state={github} onOpen={() => onTab("pr")} />
          <TaskSection ctx={ctx} actions={actions} />
          <ExtensionsDisclosure ctx={ctx} open={tab === "extensions"} />
        </div>
      ),
    },
    { id: "pr", body: <PullRequest ctx={ctx} state={github} active={visible && tab === "pr"} /> },
    ...(mcp ? [{ id: "mcp" as const, body: <McpView ctx={ctx} /> }] : []),
    ...contributions.map((panel) => ({
      id: adapterTabId(panel),
      body: <AdapterPanel ctx={ctx} panel={panel} allowFrame />,
    })),
  ];
  return (
    <aside
      data-testid="inspector"
      data-keyboard-pane
      tabIndex={-1}
      aria-label="Inspector"
      className={cn("flex min-h-0 min-w-0 flex-col bg-bg", className)}
    >
      {!hideTitle && <h2 className="sr-only">Inspector</h2>}
      <Tabs
        idPrefix={prefix}
        label="Inspector"
        value={shown}
        onChange={(t) => onTab(t as InspectorTab)}
        className="shrink-0 px-2"
        scrollable
        tabs={tabs}
      />
      {panes.map((p) => (
        <TabPanel
          key={`${ctx.session.id}:${p.id}`}
          idPrefix={prefix}
          id={p.id}
          hidden={shown !== p.id}
          className={cn(
            "relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain",
            p.flush ? "p-0" : "p-3",
          )}
        >
          {(shown === p.id || visited.has(p.id)) && p.body}
        </TabPanel>
      ))}
    </aside>
  );
}
