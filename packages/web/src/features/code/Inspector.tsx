import { Cpu, Gauge, GitPullRequest } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { MenuItem } from "../../components/ui/Menu";
import { PaneSection } from "../../components/ui/PropertyGrid";
import { HostUnavailable } from "../../components/ui/states";
import { TextLink } from "../../components/ui/TextLink";
import { useSyncStore } from "../../sync/store";
import { FamilyPanel } from "../families/FamilyPanel";
import { HostActivityContent } from "../host-activity/HostActivity";
import { INSPECTOR_TAB_EVENT } from "../keymap/events";
import { AdapterPanel } from "./AdapterPanel";
import { adapterTabId } from "./adapterIdentity";
import { ChangesTab, type WorkspaceDiff } from "./Changes";
import { type InspectorTab, useCodeContext } from "./context";
import { ExtensionsDisclosure, MobileDetails, SessionFacts, TaskSection } from "./Details";
import { FilesTab } from "./Files";
import { HistoryTab } from "./History";
import type { SessionContext } from "./hooks";
import type { InspectorTabInfo, useInspectorTabs } from "./inspectorTabs";
import { McpView } from "./Mcp";
import { PanelList } from "./PanelList";
import { GitHubStatus, PullRequest } from "./PullRequest";
import { QuickActions } from "./QuickActions";
import type { SessionActions } from "./SessionActions";
import { SessionModel } from "./SessionModel";
import { type ToolCommands, ToolsView } from "./Tools";
import type { PullRequestState } from "./usePullRequest";
import { WorkspaceBoundary } from "./WorkspaceBoundary";
import type { WorkspacePanels } from "./workspace";

export interface InspectorProps {
  ctx: SessionContext;
  github: PullRequestState;
  /** On screen: a view reads and polls only then. */
  visible: boolean;
  actions: SessionActions;
  /** What this session has now (`useInspectorTabs`). */
  available: ReturnType<typeof useInspectorTabs>;
  /** The view asked for last: the one a phone shows. */
  tab: InspectorTab;
  onTab: (t: InspectorTab) => void;
  /** The sidebar's open views; null where one view fills the page. */
  sidebar: {
    panels: WorkspacePanels;
    onToggle: (tab: InspectorTab) => void;
    onResize: (tab: InspectorTab, height: number | null) => void;
  } | null;
  /** Back to the conversation (a view that failed offers it). */
  onClose: () => void;
  /** The workspace's changes, shared with the open documents. */
  diff: WorkspaceDiff;
  /** A folder to show in the Files tree (from a document's breadcrumbs). */
  reveal: { dir: string; nonce: number } | null;
  /** The session's switches, which a phone shows in Details. */
  options: MenuItem[];
  commands: ToolCommands;
}

interface Pane {
  id: InspectorTab;
  body: ReactNode;
  flush?: boolean;
}

/** The subagents a transcript names, with the ones that can be read. */
function Subagents({ sessionId }: { sessionId: string }) {
  const items = useSyncStore((s) => s.transcripts[sessionId]?.items);
  const runs = (items ?? []).flatMap((i) => (i.kind === "subagent" ? [i] : []));
  if (runs.length === 0) return null;
  return (
    <PaneSection title="Subagents">
      <ul className="flex flex-col divide-y divide-border">
        {runs.map(({ id, data }) => (
          <li
            key={id}
            className="flex min-h-10 min-w-0 flex-wrap items-center gap-2 py-1.5 text-sm"
          >
            <span className="min-w-0 flex-1 truncate">{data.label}</span>
            <span className="text-xs text-muted">{data.status}</span>
            {data.linkedSessionId && (
              <TextLink to={`/code/${encodeURIComponent(data.linkedSessionId)}`}>
                Open (view only)
              </TextLink>
            )}
          </li>
        ))}
      </ul>
    </PaneSection>
  );
}

/** Views a link may open that Tools does not list now. */
const UNLISTED = {
  pr: { label: "Pull request", group: "Project", icon: GitPullRequest },
  model: { label: "Model and context", group: "Session", icon: Gauge },
  jobs: { label: "Host queue", group: "Running work", icon: Cpu },
} as const;

/**
 * The session's views: the repository's changes, history and files, the pull request, details,
 * and what the extensions add. In the sidebar any number are open at once, above the list of the
 * rest; a phone shows one as a page. A view mounts when it is first asked for and keeps its state
 * while it is closed.
 */
export function Inspector({
  ctx,
  github,
  visible,
  actions,
  available,
  tab,
  onTab,
  sidebar,
  onClose,
  diff,
  reveal,
  options,
  commands,
}: InspectorProps) {
  const { session } = ctx;
  const { mobile } = useCodeContext();
  const { tabs, views, mcp, family } = available;
  const [visited, setVisited] = useState<Set<InspectorTab>>(() => new Set());
  const showing = (id: InspectorTab) =>
    visible && (sidebar ? sidebar.panels.expanded.includes(id) : tab === id);
  const shown = (sidebar ? sidebar.panels.expanded : [tab]).join("\n");
  // Asked for once: hidden, nothing is; and what was asked for stays.
  useEffect(() => {
    if (!visible) return;
    const now = shown.split("\n").filter(Boolean) as InspectorTab[];
    setVisited((v) => (now.every((t) => v.has(t)) ? v : new Set([...v, ...now])));
  }, [visible, shown]);
  const ids = tabs.map((t) => t.id).join("\n");
  // Alt+] and Alt+[ step through the views while one shows.
  useEffect(() => {
    if (!visible) return;
    const step = (e: Event) => {
      const all = ids.split("\n") as InspectorTab[];
      const delta = (e as CustomEvent<number>).detail;
      const at = all.indexOf(tab);
      onTab(all[at < 0 ? 0 : (at + delta + all.length) % all.length]!);
    };
    window.addEventListener(INSPECTOR_TAB_EVENT, step);
    return () => window.removeEventListener(INSPECTOR_TAB_EVENT, step);
  }, [visible, ids, tab, onTab]);

  const panes: Pane[] = [
    { id: "changes", body: <ChangesTab ctx={ctx} diff={diff} active={showing("changes")} /> },
    { id: "history", body: <HistoryTab ctx={ctx} active={showing("history")} /> },
    { id: "files", body: <FilesTab ctx={ctx} diff={diff} reveal={reveal} />, flush: true },
    {
      id: "task",
      flush: mobile,
      body: mobile ? (
        <MobileDetails
          ctx={ctx}
          actions={actions}
          github={github}
          options={options}
          onInfo={actions.openInfo}
        />
      ) : (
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
            <ExtensionsDisclosure ctx={ctx} />
          </div>
        </div>
      ),
    },
    { id: "extensions", body: <ExtensionsDisclosure ctx={ctx} open /> },
    { id: "pr", body: <PullRequest ctx={ctx} state={github} active={showing("pr")} /> },
    { id: "model", body: <SessionModel ctx={ctx} /> },
    {
      id: "jobs",
      body:
        ctx.link === "connected" ? (
          <HostActivityContent
            hostId={session.hostId}
            nativeSessionId={session.nativeHandle?.sessionId}
          />
        ) : (
          <HostUnavailable
            compact
            hostName={ctx.hostName}
            connectivity={ctx.link === "reconnecting" ? "reconnecting" : "unreachable"}
            lastSeenAt={ctx.host?.lastSeenAt}
            detail="The queue is read from the host; it loads when it reconnects."
          />
        ),
    },
    ...(mcp ? [{ id: "mcp" as const, body: <McpView ctx={ctx} /> }] : []),
    {
      id: "sessions",
      body: (
        <>
          {family && <FamilyPanel session={session} />}
          <Subagents sessionId={session.id} />
        </>
      ),
    },
    ...views.map(({ panel }) => ({
      id: adapterTabId(panel),
      body: <AdapterPanel ctx={ctx} panel={panel} allowFrame bare hideTitle />,
    })),
  ];
  // The host's queue polls while it is mounted, so it leaves with its view.
  const keep = (id: InspectorTab) => showing(id) || (id !== "jobs" && visited.has(id));
  const listed: InspectorTabInfo[] = [
    ...tabs,
    ...(Object.keys(UNLISTED) as (keyof typeof UNLISTED)[])
      .filter((id) => keep(id) && !tabs.some((t) => t.id === id))
      .map((id) => ({ id, ...UNLISTED[id] })),
  ];
  return (
    <section
      data-testid="inspector"
      data-view={tab}
      data-keyboard-pane
      tabIndex={-1}
      aria-label="Session tools"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg outline-none"
    >
      <ToolsView
        ctx={ctx}
        actions={actions}
        tabs={tabs}
        visible={visible && (sidebar !== null || tab === "tools")}
        sidebar={sidebar && { expanded: sidebar.panels.expanded, onToggle: sidebar.onToggle }}
        asked={sidebar?.panels.asked}
        commands={commands}
      >
        {({ room, matches }) => (
          <PanelList
            tabs={listed}
            expanded={sidebar?.panels.expanded ?? []}
            heights={sidebar?.panels.heights ?? {}}
            single={sidebar ? null : tab}
            room={room}
            asked={{ tab, n: sidebar?.panels.asked ?? 0 }}
            matches={matches}
            keep={keep}
            onToggle={(t) => sidebar?.onToggle(t)}
            onResize={(t, height) => sidebar?.onResize(t, height)}
            renderPane={(id) => {
              const pane = panes.find((p) => p.id === id);
              return {
                flush: pane?.flush,
                body: (
                  <WorkspaceBoundary identity={id} onClose={onClose}>
                    {pane?.body}
                  </WorkspaceBoundary>
                ),
              };
            }}
          />
        )}
      </ToolsView>
    </section>
  );
}
