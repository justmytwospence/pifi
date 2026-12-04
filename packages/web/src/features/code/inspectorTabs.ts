import type { Panel } from "@pifi/protocol";
import {
  FileDiff,
  FolderTree,
  GitCommitHorizontal,
  GitPullRequest,
  Info,
  type LucideIcon,
  Plug,
  Puzzle,
} from "lucide-react";
import { useMemo } from "react";
import type { Tone } from "../../components/ui/Badge";
import { useContributions } from "../../sync/store";
import { adapterTabId } from "./adapterIdentity";
import type { InspectorTab } from "./context";
import type { SessionContext } from "./hooks";
import { hasMcp, mcpCounts } from "./Mcp";
import type { PullRequestState } from "./usePullRequest";

export interface InspectorTabInfo {
  id: InspectorTab;
  label: string;
  icon: LucideIcon;
  /** Shown as a badge when above zero. */
  count?: number;
  countLabel?: string;
  tone?: Tone;
}

/**
 * The inspector's tabs for this session: the fixed ones, the PR and MCP tabs when they apply, and
 * one per adapter panel. The tab strip and the collapsed icon rail both list these.
 */
export function useInspectorTabs(
  ctx: SessionContext,
  github: PullRequestState,
): { tabs: InspectorTabInfo[]; contributions: Panel[]; mcp: boolean } {
  const all = useContributions(ctx.session.id);
  const contributions = useMemo(
    () => all.filter((p) => p.contribution?.placement === "session.panel"),
    [all],
  );
  const mcp = hasMcp(ctx.session);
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
      ...contributions.map((p) => ({ id: adapterTabId(p), label: p.title, icon: Puzzle })),
    ],
    [changed, hasPr, failedChecks, mcp, mcpDown, contributions],
  );
  return { tabs, contributions, mcp };
}
