import type { Panel } from "@pifi/protocol";
import {
  FileDiff,
  FolderTree,
  GitCommitHorizontal,
  GitPullRequest,
  Info,
  type LucideIcon,
  Network,
  Plug,
  Puzzle,
} from "lucide-react";
import { useMemo } from "react";
import type { Tone } from "../../components/ui/Badge";
import { useContributions, useSyncStore } from "../../sync/store";
import { hasFamily } from "../families/panelModel";
import { adapterTabId } from "./adapterIdentity";
import type { InspectorTab } from "./context";
import type { SessionContext } from "./hooks";
import { hasMcp, mcpCounts } from "./Mcp";
import type { PullRequestState } from "./usePullRequest";

/** The tabs the inspector can show. */
export type InspectorTabId = InspectorTab;

/** Every built-in tab, in the order the inspector lists them (`extensions` is Details, opened). */
export const BUILTIN_INSPECTOR_TABS = [
  "changes",
  "history",
  "files",
  "task",
  "extensions",
  "pr",
  "mcp",
  "sessions",
] as const;

/** Whether `value` names a built-in tab (an address's `?tab=`, a stored focus). */
export function isBuiltinInspectorTab(
  value: string,
): value is Exclude<InspectorTab, `adapter:${string}`> {
  return (BUILTIN_INSPECTOR_TABS as readonly string[]).includes(value);
}

export interface InspectorTabInfo {
  id: InspectorTabId;
  label: string;
  icon: LucideIcon;
  /** Shown as a badge when above zero. */
  count?: number;
  countLabel?: string;
  tone?: Tone;
}

/**
 * The inspector's tabs for this session: the fixed ones, the PR, MCP and Sessions tabs when they
 * apply, and one per adapter panel. The tab strip and the collapsed icon rail both list these.
 */
export function useInspectorTabs(
  ctx: SessionContext,
  github: PullRequestState,
): { tabs: InspectorTabInfo[]; contributions: Panel[]; mcp: boolean; family: boolean } {
  const all = useContributions(ctx.session.id);
  const contributions = useMemo(
    () => all.filter((p) => p.contribution?.placement === "session.panel"),
    [all],
  );
  const mcp = hasMcp(ctx.session);
  const family = useSyncStore((s) => hasFamily(s.sessions, ctx.session.id));
  const changed = ctx.workspace?.git.changedFiles ?? 0;
  const failedChecks =
    github.snapshot?.checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").length ?? 0;
  const hasPr = !!github.snapshot?.pullRequest;
  const mcpDown = ctx.session.mcp ? mcpCounts(ctx.session.mcp).down : 0;
  const tabs = useMemo<InspectorTabInfo[]>(
    () => [
      {
        id: "changes",
        label: "Changes",
        icon: FileDiff,
        count: changed,
        countLabel: "changed files",
        tone: "neutral",
      },
      { id: "history", label: "History", icon: GitCommitHorizontal },
      { id: "files", label: "Files", icon: FolderTree },
      { id: "task", label: "Details", icon: Info },
      ...(hasPr
        ? [
            {
              id: "pr" as const,
              label: "PR",
              icon: GitPullRequest,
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
              icon: Plug,
              count: mcpDown,
              countLabel: "MCP servers down",
              tone: "warning" as const,
            },
          ]
        : []),
      ...(family ? [{ id: "sessions" as const, label: "Sessions", icon: Network }] : []),
      ...contributions.map((p) => ({ id: adapterTabId(p), label: p.title, icon: Puzzle })),
    ],
    [changed, hasPr, failedChecks, mcp, mcpDown, family, contributions],
  );
  return { tabs, contributions, mcp, family };
}
