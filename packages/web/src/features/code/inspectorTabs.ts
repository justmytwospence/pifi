import { type Panel, trackerText } from "@pifi/protocol";
import {
  Cpu,
  FileDiff,
  FolderTree,
  Gauge,
  GitCommitHorizontal,
  GitPullRequest,
  Info,
  type LucideIcon,
  Network,
  Plug,
  Puzzle,
  Stethoscope,
} from "lucide-react";
import { useMemo } from "react";
import type { Tone } from "../../components/ui/Badge";
import { useContributions, usePanels, useSyncStore } from "../../sync/store";
import { hasFamily } from "../families/panelModel";
import { trackerIconFor, trackerRole } from "./AdapterSlots";
import { adapterTabId } from "./adapterIdentity";
import type { InspectorTab } from "./context";
import type { SessionContext } from "./hooks";
import { hasMcp, mcpCounts } from "./Mcp";
import { isLive } from "./model";
import type { PullRequestState } from "./usePullRequest";

/** Every built-in view an address may name (`?tab=`); older links keep working. */
export const BUILTIN_INSPECTOR_TABS = [
  "changes",
  "history",
  "files",
  "task",
  "extensions",
  "pr",
  "mcp",
  "sessions",
  "tools",
  "model",
  "jobs",
] as const;

/** Whether `value` names a built-in tab (an address's `?tab=`, a stored focus). */
export function isBuiltinInspectorTab(
  value: string,
): value is Exclude<InspectorTab, `adapter:${string}`> {
  return (BUILTIN_INSPECTOR_TABS as readonly string[]).includes(value);
}

export const TOOL_GROUPS = ["Running work", "Project", "Extensions", "Session"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export interface InspectorTabInfo {
  id: InspectorTab;
  label: string;
  /** Its place in Tools. */
  group: ToolGroup;
  icon: LucideIcon;
  /** What it says now, beside its name. */
  detail?: string;
  /** Other words Tools finds it by. */
  keywords?: string[];
  /** Shown as a badge when above zero. */
  count?: number;
  countLabel?: string;
  tone?: Tone;
}

/** A contribution that opens as a view of its own. */
export interface ContributionView {
  /** The panel that names it and that it shows. */
  panel: Panel;
  group: ToolGroup;
  detail?: string;
}

/**
 * The extensions' views: their session panels, and the trackers and pills that have a detail to
 * open. A tracker and a panel an extension gives the same name are one view: the panel, with the
 * tracker's state beside it. Work in progress is listed with the running work.
 */
export function contributionViews(contributions: Panel[], live: boolean): ContributionView[] {
  const views: ContributionView[] = contributions
    .filter((p) => p.contribution?.placement === "session.panel")
    .map((panel) => ({ panel, group: "Extensions" }));
  for (const p of contributions) {
    const placement = p.contribution?.placement;
    if (placement !== "composer.tracker" && placement !== "composer.pill") continue;
    const tracker = p.contribution?.tracker;
    if (tracker?.detail === false) continue;
    const group: ToolGroup =
      placement === "composer.tracker" && trackerRole(p) === "activity"
        ? "Running work"
        : "Extensions";
    // What a tracker last said outlives Pi: once Pi is gone nothing is running any more.
    const status = !live && tracker?.status === "running" ? undefined : tracker?.status;
    const said = trackerText("", tracker).trim().replace(/^· /, "");
    const detail =
      [status && status !== "idle" ? status : null, said || null].filter(Boolean).join(" · ") ||
      undefined;
    const same = views.find(
      (v) => v.panel.adapterId === p.adapterId && v.panel.title === p.title && v.panel !== p,
    );
    if (!same) views.push({ panel: p, group, ...(detail ? { detail } : {}) });
    else {
      if (group === "Running work") same.group = group;
      if (detail) same.detail = detail;
    }
  }
  return views;
}

/**
 * The views this session has now: the fixed ones, the pull request, MCP and family when they
 * apply, and one per extension view. Tools lists them; the reader shows them one at a time.
 */
export function useInspectorTabs(
  ctx: SessionContext,
  github: PullRequestState,
): {
  tabs: InspectorTabInfo[];
  views: ContributionView[];
  mcp: boolean;
  family: boolean;
  subagents: boolean;
} {
  const { session } = ctx;
  const all = useContributions(session.id);
  const live = isLive(session);
  const panels = usePanels(session.id);
  const views = useMemo(() => {
    const result = contributionViews(all, live);
    for (const panel of panels) {
      // Ordinary Pi setWidget text is useful on a phone even with no adapter installed.
      if (panel.contribution || !panel.slot.startsWith("widget:") || !panel.node) continue;
      result.push({ panel, group: live ? "Running work" : "Extensions" });
    }
    return result;
  }, [all, live, panels]);
  const mcp = hasMcp(session);
  const family = useSyncStore((s) => hasFamily(s.sessions, session.id));
  const subagents = useSyncStore(
    (s) => s.transcripts[session.id]?.items.some((i) => i.kind === "subagent") ?? false,
  );
  const changed = ctx.workspace?.git.changedFiles ?? 0;
  const failedChecks =
    github.snapshot?.checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").length ?? 0;
  const hasPr = !!github.snapshot?.pullRequest;
  const mcpDown = session.mcp ? mcpCounts(session.mcp).down : 0;
  const hasModel = !!session.model;
  const jobs = live && ctx.link === "connected";
  const tabs = useMemo<InspectorTabInfo[]>(
    () => [
      {
        id: "changes",
        label: "Changes",
        group: "Project",
        icon: FileDiff,
        keywords: ["diff", "review", "git"],
        count: changed,
        countLabel: "changed files",
        tone: "neutral",
      },
      {
        id: "history",
        label: "History",
        group: "Project",
        icon: GitCommitHorizontal,
        keywords: ["commits", "git", "log", "branch"],
      },
      {
        id: "files",
        label: "Files",
        group: "Project",
        icon: FolderTree,
        keywords: ["search", "browse", "open"],
      },
      {
        id: "task",
        label: "Details",
        group: "Session",
        icon: Info,
        keywords: ["task", "path", "working directory", "branch", "host", "issue", "policies"],
      },
      ...(hasPr
        ? [
            {
              id: "pr" as const,
              label: "PR",
              group: "Project" as const,
              icon: GitPullRequest,
              keywords: ["pull request", "github", "checks", "merge"],
              count: failedChecks,
              countLabel: "failed checks",
              tone: "danger" as const,
            },
          ]
        : []),
      ...(mcp
        ? [
            {
              id: "mcp" as const,
              label: "MCP",
              group: "Session" as const,
              icon: Plug,
              keywords: ["servers", "tools", "sign in"],
              count: mcpDown,
              countLabel: "MCP servers down",
              tone: "warning" as const,
            },
          ]
        : []),
      ...(family || subagents
        ? [
            {
              id: "sessions" as const,
              label: "Sessions",
              group: "Running work" as const,
              icon: Network,
              keywords: ["family", "subagents", "children", "parent", "started"],
            },
          ]
        : []),
      ...(jobs
        ? [
            {
              id: "jobs" as const,
              label: "Host queue",
              group: "Running work" as const,
              icon: Cpu,
              keywords: ["jobs", "background", "processes", "activity"],
            },
          ]
        : []),
      ...(hasModel
        ? [
            {
              id: "model" as const,
              label: "Model and context",
              group: "Session" as const,
              icon: Gauge,
              keywords: ["effort", "thinking", "compact", "tokens"],
            },
          ]
        : []),
      ...views.map(({ panel, group, detail }) => ({
        id: adapterTabId(panel),
        label: panel.title,
        group,
        icon: trackerIconFor(panel.contribution?.tracker?.icon) ?? Puzzle,
        keywords: [panel.adapterId],
        ...(detail ? { detail } : {}),
      })),
      {
        id: "extensions" as const,
        label: "Diagnostics",
        group: "Session" as const,
        icon: Stethoscope,
        keywords: ["extensions", "adapters", "problems"],
      },
    ],
    [changed, hasPr, failedChecks, mcp, mcpDown, family, subagents, jobs, hasModel, views],
  );
  return { tabs, views, mcp, family, subagents };
}
