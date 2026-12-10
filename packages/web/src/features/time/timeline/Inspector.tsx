import { ExternalLink, X, ZoomIn } from "lucide-react";
import { Link } from "react-router";
import { Button } from "../../../components/ui";
import { RankBars } from "../charts/Lists";
import { fmtHm, fmtLeverage, fmtX, ratio } from "../format";
import { INK, ProjectTile } from "../ui";
import { clock } from "./DayChart";
import { type Iv, type Lane, laneStats, type Visit, type WindowStats } from "./model";

export function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[12.5px] tabular-nums">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const ENDED: Record<string, string> = {
  focus_out: "you left the pane",
  idle: "you went quiet",
  switch: "you moved to another session",
  prompt: "the prompt was sent",
};

/** What the selected stretch of the day holds: the whole visible window until you pick something. */
export function Inspector({
  title,
  window: win,
  stats,
  visit,
  lane,
  selection,
  color,
  label,
  hostName,
  project,
  onProject,
  onHoverProject,
  hoveredProject,
  onClear,
  onZoom,
}: {
  title: string;
  window: Iv;
  stats: WindowStats;
  visit: { v: Visit; lane: Lane | null } | null;
  lane: Lane | null;
  selection: boolean;
  color: (projectKey: string) => string;
  label: (projectKey: string) => string;
  hostName: (id: string) => string;
  project: string | null;
  onProject: (key: string) => void;
  onHoverProject: (key: string | null) => void;
  hoveredProject: string | null;
  onClear: () => void;
  onZoom: () => void;
}) {
  const att = stats.attentionMs + stats.estimatedMs;
  const picked = lane ?? visit?.lane ?? null;
  const ps = picked ? laneStats(picked, win[0], win[1]) : null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto text-[12.5px]">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold">{title}</div>
          <div className="text-xs text-subtle tabular-nums">
            {clock(win[0])} – {clock(win[1])} · {fmtHm(win[1] - win[0])}
          </div>
        </div>
        {selection ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Zoom to this stretch"
              title="Zoom to this stretch"
              onClick={onZoom}
            >
              <ZoomIn className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Clear selection"
              title="Clear selection"
              onClick={onClear}
            >
              <X className="size-4" />
            </Button>
          </>
        ) : null}
      </div>
      {visit ? (
        <div className="border-b border-border px-4 py-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted">
            Visit
            <span className="rounded border border-border-strong px-1 text-[10.5px]">
              {visit.v.estimated ? "estimated" : "measured"}
            </span>
          </div>
          <Facts
            rows={[
              ["Length", fmtHm(visit.v.to - visit.v.from)],
              ...(visit.v.estimated
                ? ([["Based on", "prompt timing"]] as [string, string][])
                : ([
                    ["Reviewing", fmtHm(visit.v.raw.reviewingMs)],
                    ["Composing", fmtHm(visit.v.raw.composingMs)],
                    ["Deciding", fmtHm(visit.v.raw.decidingMs)],
                    ["Watching (not counted)", fmtHm(visit.v.raw.watchingMs)],
                    ["Seen through", visit.v.raw.source],
                  ] as [string, string][])),
              ["Ended when", ENDED[visit.v.raw.endedBy] ?? visit.v.raw.endedBy],
            ]}
          />
        </div>
      ) : null}
      {picked && ps ? (
        <div className="border-b border-border px-4 py-3">
          <div className="flex items-start gap-1.5">
            <ProjectTile
              id={picked.projectKey}
              name={label(picked.projectKey)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="font-semibold break-words">{picked.title}</div>
              <div className="truncate text-xs text-subtle">
                {label(picked.projectKey)}
                {picked.hostId ? ` \u00b7 ${hostName(picked.hostId)}` : ""}
                {picked.sessions > 1 ? ` \u00b7 ${picked.sessions} sessions` : ""}
                {picked.subagent ? " \u00b7 subagent" : ""}
              </div>
            </div>
            {picked.sessionId ? (
              <Link
                to={`/code/${picked.sessionId}`}
                title="Open session"
                aria-label="Open session"
                className="text-muted hover:text-text"
              >
                <ExternalLink className="size-4" />
              </Link>
            ) : null}
          </div>
          <div className="mt-2">
            <Facts
              rows={[
                [
                  "Your attention",
                  `${fmtHm(ps.attentionMs)} in ${ps.visits} ${ps.visits === 1 ? "visit" : "visits"}`,
                ],
                ["Agent ran", fmtHm(ps.agentMs)],
                ["Waited, away included", fmtHm(ps.waitMs)],
              ]}
            />
          </div>
        </div>
      ) : null}
      <div className="border-b border-border px-4 py-3">
        <div className="mb-1.5 text-xs text-muted">{selection ? "In this stretch" : "In view"}</div>
        <Facts
          rows={[
            [
              "Your attention",
              <span key="a">
                {fmtHm(att)}
                {stats.estimatedMs > 0 ? (
                  <span className="text-subtle"> ({fmtHm(stats.estimatedMs)} est.)</span>
                ) : null}
              </span>,
            ],
            ["Bridged between visits", fmtHm(stats.bridgedMs)],
            ["Visits", `${stats.visits} \u00b7 ${stats.switches} switches`],
            ["Agent-hours", fmtHm(stats.agentMs)],
            ...(stats.backgroundMs > 0
              ? [["incl. background work", fmtHm(stats.backgroundMs)] as [string, string]]
              : []),
            [
              "Agents at once",
              `up to ${stats.peakRunning} \u00b7 ${fmtX(ratio(stats.agentMs, stats.agentWallMs))} average`,
            ],
            ["Leverage", fmtLeverage(stats.agentMs, att)],
            ["Waited on you", `${fmtHm(stats.contendedWaitMs)} while you worked`],
          ]}
        />
      </div>
      <div className="px-2.5 py-3">
        <div className="mb-1 flex items-baseline justify-between px-1.5 text-xs text-muted">
          <span>Your attention by project</span>
          <span>agents</span>
        </div>
        <RankBars
          rows={stats.byProject
            .filter((p) => p.attentionMs > 0 || p.agentMs > 0)
            .map((p) => ({
              key: p.key,
              label: label(p.key),
              color: color(p.key),
              value: p.attentionMs,
              note: p.agentMs > 0 ? fmtHm(p.agentMs) : "",
            }))}
          format={fmtHm}
          barColor={INK.you}
          selected={project}
          hovered={hoveredProject}
          onHover={onHoverProject}
          onPick={onProject}
          empty="No attention recorded in this stretch."
        />
      </div>
    </div>
  );
}
