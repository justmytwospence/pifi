import { PanelRightClose } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { CountBadge } from "../../components/ui/Badge";
import { IconButton } from "../../components/ui/IconButton";
import { PaneSection } from "../../components/ui/PropertyGrid";
import { TabPanel, Tabs } from "../../components/ui/Tabs";
import { cn } from "../../lib/cn";
import { FamilyPanel } from "../families/FamilyPanel";
import { INSPECTOR_TAB_EVENT } from "../keymap/events";
import { AdapterPanel } from "./AdapterPanel";
import { adapterTabId } from "./adapterIdentity";
import { ChangesTab, type WorkspaceDiff } from "./Changes";
import type { InspectorTab } from "./context";
import { ExtensionsDisclosure, SessionFacts, TaskSection } from "./Details";
import { FilesTab } from "./Files";
import { HistoryTab } from "./History";
import type { SessionContext } from "./hooks";
import { type InspectorTabId, useInspectorTabs } from "./inspectorTabs";
import { McpView } from "./Mcp";
import { GitHubStatus, PullRequest } from "./PullRequest";
import { QuickActions } from "./QuickActions";
import type { SessionActions } from "./SessionActions";
import type { PullRequestState } from "./usePullRequest";
import { WorkspaceHistory, type WorkspaceHistoryProps } from "./WorkspaceHistory";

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
  /** Back and forward through the workspace's views. */
  history?: WorkspaceHistoryProps;
  /** Collapse the docked inspector to its rail (the drawer closes on its own). */
  onCollapse?: () => void;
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
  history,
  onCollapse,
}: InspectorProps) {
  const prefix = useId();
  // `?tab=extensions` (older links) is Details with its Extensions line open.
  const shown: InspectorTabId = tab === "extensions" ? "task" : tab;
  const { tabs: tabInfo, contributions, mcp, family } = useInspectorTabs(ctx, github);
  const [visited, setVisited] = useState<Set<InspectorTabId>>(() => new Set([shown]));
  useEffect(() => setVisited((v) => (v.has(shown) ? v : new Set(v).add(shown))), [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: discard previously mounted panes when changing sessions
  useEffect(() => setVisited(new Set(["changes"])), [ctx.session.id]);
  useEffect(() => {
    if (tab.startsWith("adapter:") && !contributions.some((p) => adapterTabId(p) === tab))
      onTab("changes");
    if (tab === "mcp" && !mcp) onTab("changes");
    if (tab === "sessions" && !family) onTab("changes");
  }, [contributions, tab, onTab, mcp, family]);
  const tabs = tabInfo.map((t) => ({
    id: t.id,
    label: t.label,
    badge:
      t.count !== undefined ? (
        <CountBadge count={t.count} label={t.countLabel ?? ""} tone={t.tone} />
      ) : undefined,
  }));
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
  const panes: { id: InspectorTabId; body: ReactNode; flush?: boolean }[] = [
    { id: "changes", body: <ChangesTab ctx={ctx} diff={diff} /> },
    { id: "history", body: <HistoryTab ctx={ctx} active={visible && shown === "history"} /> },
    { id: "files", body: <FilesTab ctx={ctx} diff={diff} reveal={reveal} />, flush: true },
    {
      id: "task",
      body: (
        <div className="flex min-w-0 flex-col [&>section:first-child]:pt-1">
          <PaneSection title="Session">
            <SessionFacts ctx={ctx} />
          </PaneSection>
          <GitHubStatus ctx={ctx} state={github} onOpen={() => onTab("pr")} />
          {ctx.task && (
            <PaneSection title="Task">
              <TaskSection ctx={ctx} actions={actions} />
            </PaneSection>
          )}
          <QuickActions ctx={ctx} />
          <div className="pt-4">
            <ExtensionsDisclosure ctx={ctx} open={tab === "extensions"} />
          </div>
        </div>
      ),
    },
    { id: "pr", body: <PullRequest ctx={ctx} state={github} active={visible && tab === "pr"} /> },
    ...(mcp ? [{ id: "mcp" as const, body: <McpView ctx={ctx} /> }] : []),
    ...(family ? [{ id: "sessions" as const, body: <FamilyPanel session={ctx.session} /> }] : []),
    ...contributions.map((panel) => ({
      id: adapterTabId(panel),
      body: <AdapterPanel ctx={ctx} panel={panel} allowFrame bare hideTitle />,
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
      <div className="flex min-w-0 shrink-0 items-center border-b border-border">
        <Tabs
          idPrefix={prefix}
          label="Inspector"
          value={shown}
          onChange={(t) => onTab(t as InspectorTab)}
          className="min-w-0 flex-1 border-b-0! px-2"
          scrollable
          tabs={tabs}
        />
        {history && <WorkspaceHistory {...history} />}
        {onCollapse && (
          <IconButton
            label="Hide inspector"
            icon={<PanelRightClose className="size-4" />}
            onClick={onCollapse}
            className="mr-1 shrink-0"
          />
        )}
      </div>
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
