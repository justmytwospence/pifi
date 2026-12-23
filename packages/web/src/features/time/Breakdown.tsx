import type { LedgerSessionRow, LedgerSummary } from "@pifi/protocol";
import { ArrowLeft, ChevronRight, ExternalLink, GanttChart, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Button, Popover } from "../../components/ui";
import { cn } from "../../lib/cn";
import { useLedgerSessions, useRangeSessions, useSummary } from "./api";
import { modelAmounts, modelColor, modelGroups, modelLabel } from "./breakdownModels";
import { CACHE_INK, COST_INK, moneySeries, timeSeries, WALL_INK } from "./breakdownSeries";
import { bucketLabels, bucketTitle } from "./buckets";
import { MirrorBars } from "./charts/MirrorBars";
import type { Tile, TreeGroup } from "./charts/squarify";
import { Treemap } from "./charts/Treemap";
import { groupColor } from "./colors";
import { EffortMatrix, Plans } from "./cost";
import { useFlip } from "./flip";
import { fmtDelta, fmtHm, fmtLeverage, fmtPct, fmtTokens, fmtUsd, fmtX, ratio } from "./format";
import { fresh, Gate, NoHosts } from "./Gate";
import { useTimeHover } from "./hover";
import {
  type Amounts,
  addAmounts,
  attentionOf,
  cacheHit,
  fmtMetric,
  type Grouping,
  isMoney,
  METRIC_NAME,
  type Metric,
  metricOf,
  softOf,
  tokensOf,
  ZERO,
} from "./metric";
import { QuotaWindows, useQuotaWarning } from "./QuotaWindows";
import { dayKey } from "./range";
import {
  BarCell,
  INK,
  Key,
  MIX,
  ProjectTile,
  Section,
  Stat,
  Stats,
  TABLE,
  TD,
  TH,
  TipRow,
} from "./ui";
import { type TimeState, useGroupLabel, useHostName } from "./useTime";

const sum = (rec: Record<string, number>) => Object.values(rec).reduce((n, v) => n + v, 0);
const groupOf = (r: { projectId: string | null }) => r.projectId ?? "unassigned";
/** The key for estimated attention in the map: a tile's color, then the same washed out. */
const SOFT_KEY =
  "linear-gradient(to bottom, var(--pifi-muted) 50%, color-mix(in oklab, var(--pifi-muted) 40%, transparent) 50%)";

interface Readout {
  kind: "range" | "project" | "session" | "bucket" | "model";
  /** What the numbers are for; null for the whole range. */
  name: string | null;
  att: number | null;
  agentMs: number | null;
  wallMs: number | null;
  tokens: number | null;
  /** Cache reads as a share of input; null where it is not known. */
  cacheHit: number | null;
  /** Null where the data does not split it this finely. */
  waitMs: number | null;
  awayMs: number | null;
  cost: number | null;
  sub: number | null;
  attSpark: number[] | undefined;
  agSpark: number[] | undefined;
  attDetail: ReactNode;
  agDetail: ReactNode;
}

export function Breakdown({ time }: { time: TimeState }) {
  const res = useSummary(time.bounds, time.scopeId);
  return (
    <Gate res={res} label="time">
      {(s) => <BreakdownBody s={s} time={time} reload={res.reload} />}
    </Gate>
  );
}

export function BreakdownBody({
  s,
  time,
  reload = () => {},
}: {
  s: LedgerSummary;
  time: TimeState;
  reload?: () => void;
}) {
  const label = useGroupLabel();
  const hostName = useHostName();
  const navigate = useNavigate();
  const location = useLocation();
  const hover = useTimeHover((h) => h.key);
  const setHover = useTimeHover((h) => h.set);
  const [bucket, setBucket] = useState<number | null>(null);
  const [tile, setTile] = useState<Tile | null>(null);
  // A Pi session lit from the sessions table, with a project focused.
  const [rowHover, setRowHover] = useState<string | null>(null);
  const litSession = tile?.kind === "leaf" ? tile.key : rowHover;
  const metric: Metric = time.metric ?? "attention";
  const money = isMoney(metric);
  // Only cost and tokens are split by model; the others always group by project.
  const grouping: Grouping = money ? (time.grouping ?? "project") : "project";
  const byModel = grouping === "model";
  const est = time.estimated;
  const setMetric = (m: Metric) => time.set({ by: m === "attention" ? null : m });
  // A bucket pinned from the bars narrows the map to it; a new range lets it go.
  const rangeKey = `${time.kind}|${time.bounds[0]?.getTime()}`;
  const [pinState, setPinState] = useState<{ range: string; i: number } | null>(null);
  const pin =
    pinState && pinState.range === rangeKey && pinState.i < s.buckets.length ? pinState.i : null;
  const setPin = (i: number | null) => setPinState(i === null ? null : { range: rangeKey, i });
  const pinned = pin !== null ? s.buckets[pin]! : null;
  const from = pinned ? new Date(pinned.from) : time.bounds[0]!;
  const to = pinned ? new Date(pinned.to) : time.bounds[time.bounds.length - 1]!;
  const allRes = useRangeSessions(from, to, time.scopeId);
  const projRes = useLedgerSessions(from, to, time.scopeId, time.project);
  // Sessions not answered yet for this selection (a failed request is not waited on).
  const pendingRes = (r: typeof allRes) => (!r.data || r.stale) && !r.error;
  const sessionsLoading = pendingRes(allRes) || (!!time.project && pendingRes(projRes));

  const focused = s.groups.find((g) => g.key === time.project) ?? null;
  // The group whose share is drawn in color: the one under the pointer, else the focused one.
  const lit = hover ?? focused?.key ?? null;
  const t = focused?.totals ?? s.totals;
  const att = attentionOf(t, est);
  const all = attentionOf(s.totals, est);
  const unit = time.kind === "day" ? 60_000 : 3_600_000;
  const { labels, every, until } = bucketLabels(time.kind, s.buckets);

  // Model grouping reads summaries that are narrowed to the focused project and the pinned day.
  const pinBounds = useMemo(
    () => (pinned ? [new Date(pinned.from), new Date(pinned.to)] : time.bounds),
    [pinned, time.bounds],
  );
  const projectSummary = useSummary(
    time.bounds,
    time.scopeId,
    time.project,
    byModel && !!time.project,
  );
  const pinSummary = useSummary(pinBounds, time.scopeId, time.project, byModel && pinned !== null);
  const chartSrc = !byModel || !time.project ? s : fresh(projectSummary, s);
  const ready = (r: typeof pinSummary) => (r.data && !r.stale && !r.error ? r.data : null);
  // Never another selection's models under this one's name: wait for the narrowed answer.
  const mapSrc: LedgerSummary | null = !byModel
    ? s
    : pinned
      ? ready(pinSummary)
      : time.project
        ? ready(projectSummary)
        : s;
  const mapFailed =
    byModel && !mapSrc && !!(pinned ? pinSummary.error : time.project && projectSummary.error);
  // A lit project keeps its color; a lit model has the color its tile has.
  const litColor = lit ? (byModel ? modelColor(chartSrc, lit) : groupColor(lit, label(lit))) : null;
  const ts = useMemo(
    () => timeSeries(s, { unit, est, lit: money ? null : lit, litColor, kind: time.kind }),
    [s, unit, est, money, lit, litColor, time.kind],
  );
  const daily = useMemo(
    () => (money ? moneySeries(chartSrc, { grouping, lit, litColor }) : ts),
    [money, ts, chartSrc, grouping, lit, litColor],
  );

  // The map's numbers: projects over the range, or over the pinned bucket, and their sessions.
  const map = useMemo(() => {
    const rows = allRes.data && !allRes.stale ? allRes.data.sessions : [];
    const byGroup = new Map<string, LedgerSessionRow[]>();
    for (const r of rows) {
      const k = groupOf(r);
      const list = byGroup.get(k);
      if (list) list.push(r);
      else byGroup.set(k, [r]);
    }
    if (time.project && projRes.data && !projRes.stale) {
      byGroup.set(time.project, projRes.data.sessions);
    }
    const amounts = new Map<string, Amounts>();
    for (const g of s.groups) {
      if (!pinned) {
        amounts.set(g.key, g.totals);
        continue;
      }
      // A bucket splits attention and agent time by project; waits and cost come from its sessions.
      const fromRows = (byGroup.get(g.key) ?? []).reduce<Amounts>(addAmounts, ZERO);
      amounts.set(g.key, {
        attentionMs: pinned.attentionMs[g.key] ?? 0,
        estimatedAttentionMs: pinned.estimatedAttentionMs[g.key] ?? 0,
        agentMs: pinned.agentMsByGroup[g.key] ?? 0,
        contendedWaitMs: fromRows.contendedWaitMs,
        apiCostUsd: pinned.costByGroup?.[g.key] ?? fromRows.apiCostUsd,
        // A day only counts tokens as one total per project: all of it goes in `input`.
        tokens:
          pinned.tokensByGroup?.[g.key] !== undefined
            ? { input: pinned.tokensByGroup[g.key]!, output: 0, cacheRead: 0, cacheWrite: 0 }
            : fromRows.tokens,
      });
    }
    const projectGroups: TreeGroup[] = s.groups.map((g) => {
      const a = amounts.get(g.key)!;
      const n = label(g.key);
      return {
        key: g.key,
        label: n,
        color: groupColor(g.key, n),
        value: metricOf(metric, a, est),
        soft: softOf(metric, a, est),
        leaves: (byGroup.get(g.key) ?? []).map((r) => ({
          key: r.sessionKey,
          label: r.title,
          value: metricOf(metric, r, est),
          soft: softOf(metric, r, est),
        })),
      };
    });
    const sessions = new Map<string, LedgerSessionRow>();
    for (const rs of byGroup.values()) for (const r of rs) sessions.set(r.sessionKey, r);
    const groups = byModel
      ? mapSrc
        ? modelGroups(mapSrc, metric === "tokens" ? "tokens" : "cost", (k) =>
            modelColor(chartSrc, k),
          )
        : []
      : projectGroups;
    return { groups, amounts, byGroup, sessions };
  }, [
    allRes.data,
    allRes.stale,
    projRes.data,
    projRes.stale,
    s,
    pinned,
    metric,
    est,
    label,
    time.project,
    byModel,
    mapSrc,
    chartSrc,
  ]);

  // A model opened in the map, only while it has something to show (a $0 model has no tile).
  const modelZoom =
    byModel && time.zoomModel && map.groups.some((g) => g.key === time.zoomModel)
      ? time.zoomModel
      : null;

  // The table follows the chosen metric, over the whole range.
  const ranked = useMemo(
    () =>
      [...s.groups].sort(
        (a, b) => metricOf(metric, b.totals, est) - metricOf(metric, a.totals, est),
      ),
    [s.groups, metric, est],
  );
  const maxA = Math.max(...s.groups.map((x) => attentionOf(x.totals, est)), 0);
  const maxG = Math.max(...s.groups.map((x) => x.totals.agentMs), 0);
  const tbody = useRef<HTMLTableSectionElement>(null);
  useFlip(tbody, ranked.map((g) => g.key).join("|"));

  if (s.coverage.reportingHostIds.length === 0) return <NoHosts />;

  const moneyTip = (i: number) => {
    const b = chartSrc.buckets[i] ?? s.buckets[i]!;
    const models = Object.entries(b.costByModel)
      .filter(([, v]) => v > 0)
      .sort((x, y) => y[1] - x[1]);
    return (
      <>
        <div className="mb-1 font-semibold">{bucketTitle(time.kind, b.from)}</div>
        <TipRow color={COST_INK} label="Cost" value={fmtUsd(b.apiCostUsd)} strong />
        {models.slice(0, 5).map(([k, v]) => (
          <TipRow key={k} label={modelLabel(k)} value={fmtUsd(v)} />
        ))}
        {models.length > 5 ? <TipRow label={`${models.length - 5} more`} value="" /> : null}
        <div className="my-1 border-t border-border" />
        <TipRow
          color={INK.agents}
          label="Tokens"
          value={b.tokens ? fmtTokens(tokensOf(b.tokens)) : "\u2013"}
          strong
        />
        {b.tokens ? (
          <TipRow
            color={CACHE_INK}
            label={`Cache reads (${fmtPct(cacheHit(b.tokens))} hit)`}
            value={fmtTokens(b.tokens.cacheRead)}
          />
        ) : null}
        <div className="mt-1 text-subtle">
          {pin === i ? "Click to unpin the map" : "Click to pin the map to it"}
        </div>
      </>
    );
  };
  const tip = (i: number) => {
    if (money) return moneyTip(i);
    const b = s.buckets[i]!;
    const per = Object.keys({ ...b.attentionMs, ...b.estimatedAttentionMs })
      .map((k) => ({
        k,
        v: (b.attentionMs[k] ?? 0) + (est ? (b.estimatedAttentionMs[k] ?? 0) : 0),
      }))
      .filter((x) => x.v > 0)
      .sort((x, y) => y.v - x.v);
    return (
      <>
        <div className="mb-1 font-semibold">{bucketTitle(time.kind, b.from)}</div>
        <TipRow
          color={INK.you}
          label="Your attention"
          value={fmtHm(per.reduce((n, x) => n + x.v, 0))}
          strong
        />
        {per.slice(0, 5).map((x) => (
          <TipRow
            key={x.k}
            color={groupColor(x.k, label(x.k))}
            label={label(x.k)}
            value={fmtHm(x.v)}
          />
        ))}
        {per.length > 5 ? <TipRow label={`${per.length - 5} more`} value="" /> : null}
        <div className="my-1 border-t border-border" />
        <TipRow color={INK.agents} label="Agent-hours" value={fmtHm(b.agentMs)} strong />
        {(b.backgroundAgentMs ?? 0) > 0 ? (
          <TipRow label="incl. background work" value={fmtHm(b.backgroundAgentMs!)} />
        ) : null}
        {b.agentWallMs !== undefined ? (
          <TipRow
            color={WALL_INK}
            label={`Wall-clock${b.agentWallMs > 0 ? ` (${fmtX(ratio(b.agentMs, b.agentWallMs))} parallel)` : ""}`}
            value={fmtHm(b.agentWallMs)}
          />
        ) : null}
        <TipRow color={INK.wait} label="Waited on you" value={fmtHm(b.contendedWaitMs)} />
        <div className="mt-1 text-subtle">
          {pin === i ? "Click to unpin the map" : "Click to pin the map to it"}
        </div>
      </>
    );
  };

  // What plugin-declared background work added to agent-hours, by source, biggest first.
  const backgroundRows = (a: Amounts): [string, number][] => {
    const rows = Object.entries(a.backgroundAgentMsBySource ?? {})
      .filter(([, ms]) => ms > 0)
      .sort((x, y) => y[1] - x[1]);
    if (rows.length === 0 && (a.backgroundAgentMs ?? 0) > 0) return [["", a.backgroundAgentMs!]];
    return rows;
  };
  const amountRows = (a: Amounts, wallMs?: number) => {
    const attn = a.attentionMs + (est ? a.estimatedAttentionMs : 0);
    const row = (m: Metric | null, l: string, v: string, color?: string) => (
      <TipRow key={l} color={color} label={l} value={v} strong={m === metric} />
    );
    return (
      <>
        {row(
          "attention",
          est && a.estimatedAttentionMs > 0
            ? `Attention (${fmtHm(a.estimatedAttentionMs)} est.)`
            : "Attention",
          fmtHm(attn),
          INK.you,
        )}
        {row("agents", "Agent-hours", fmtHm(a.agentMs), INK.agents)}
        {backgroundRows(a).map(([source, ms]) =>
          row(null, source === "" ? "incl. background work" : `incl. ${source}`, fmtHm(ms)),
        )}
        {wallMs !== undefined
          ? row(
              null,
              wallMs > 0 ? `Wall-clock (${fmtX(ratio(a.agentMs, wallMs))} parallel)` : "Wall-clock",
              fmtHm(wallMs),
              WALL_INK,
            )
          : null}
        {row(null, "Leverage", fmtLeverage(a.agentMs, attn))}
        {row("waiting", "Waiting on you", fmtHm(a.contendedWaitMs), INK.wait)}
        {row("cost", "Cost", fmtUsd(a.apiCostUsd))}
        {a.tokens ? row("tokens", "Tokens", fmtTokens(tokensOf(a.tokens))) : null}
      </>
    );
  };
  const tileTip = (tile: Tile): ReactNode => {
    const g = tile.group;
    if (byModel) {
      const a = mapSrc ? modelAmounts(mapSrc, tile.kind === "leaf" ? tile.key : g) : null;
      if (tile.kind === "rest") {
        return (
          <>
            <div className="mb-1 font-semibold">Smaller effort levels</div>
            <TipRow label={METRIC_NAME[metric]} value={fmtMetric(metric, tile.value)} strong />
          </>
        );
      }
      if (!a) return null;
      const whole = map.groups.reduce((n, x) => n + x.value, 0);
      return (
        <>
          <div className="mb-1 flex items-baseline gap-2 font-semibold">
            <span className="truncate">{a.label}</span>
            {tile.kind === "group" ? (
              <span className="ml-auto font-normal text-subtle">
                {fmtPct(ratio(tile.value, whole))} of {METRIC_NAME[metric].toLowerCase()}
              </span>
            ) : null}
          </div>
          <TipRow label="Cost" value={fmtUsd(a.cost)} strong={metric === "cost"} />
          <TipRow label="Tokens" value={fmtTokens(a.tokens)} strong={metric === "tokens"} />
          <TipRow label="Cache hit" value={fmtPct(a.cacheHit)} />
          {a.calls > 0 ? <TipRow label="Calls" value={String(a.calls)} /> : null}
          {tile.kind === "group" && !modelZoom ? (
            <div className="mt-1 text-subtle">Click to open {a.label}</div>
          ) : null}
        </>
      );
    }
    const name = label(g);
    if (tile.kind === "leaf") {
      const r = map.sessions.get(tile.key);
      if (!r) return null;
      return (
        <>
          <div className="mb-0.5 line-clamp-2 font-semibold">{r.title}</div>
          <div className="mb-1 truncate text-subtle">
            {name} · {hostName(r.hostId)} · {r.visits} {r.visits === 1 ? "visit" : "visits"}
            {r.subagent ? " \u00b7 subagent" : ""}
          </div>
          {amountRows(r)}
          <div className="mt-1 text-subtle">
            {time.project ? "Click for links" : `Click to open ${name}`}
          </div>
        </>
      );
    }
    const a = map.amounts.get(g) ?? ZERO;
    const wallMs = pinned
      ? pinned.agentWallMsByGroup?.[g]
      : s.groups.find((x) => x.key === g)?.totals.agentWallMs;
    const whole = map.groups.reduce((n, x) => n + x.value, 0);
    if (tile.kind === "rest") {
      return (
        <>
          <div className="mb-1 font-semibold">
            {tile.count > 0
              ? `${tile.count} smaller ${tile.count === 1 ? "session" : "sessions"} in ${name}`
              : `The rest of ${name}`}
          </div>
          <TipRow label={METRIC_NAME[metric]} value={fmtMetric(metric, tile.value)} strong />
          <div className="mt-1 text-subtle">
            {time.project ? "Too small to draw here" : `Click to open ${name}`}
          </div>
        </>
      );
    }
    const top = [...(map.byGroup.get(g) ?? [])]
      .map((r) => ({ r, v: metricOf(metric, r, est) }))
      .filter((x) => x.v > 0)
      .sort((x, y) => y.v - x.v)
      .slice(0, 3);
    return (
      <>
        <div className="mb-1 flex items-baseline gap-2 font-semibold">
          <span className="truncate">{name}</span>
          <span className="ml-auto font-normal text-subtle">
            {fmtPct(ratio(tile.value, whole))} of {METRIC_NAME[metric].toLowerCase()}
          </span>
        </div>
        {amountRows(a, wallMs)}
        {top.length > 0 ? (
          <>
            <div className="mt-1.5 mb-0.5 border-t border-border pt-1 text-subtle">
              Top Pi sessions
            </div>
            {top.map((x) => (
              <TipRow key={x.r.sessionKey} label={x.r.title} value={fmtMetric(metric, x.v)} />
            ))}
          </>
        ) : null}
        {time.project ? null : <div className="mt-1 text-subtle">Click to open {name}</div>}
      </>
    );
  };
  const tileMenu = (tile: Tile, close: () => void): ReactNode => {
    const r = map.sessions.get(tile.key);
    if (!r) return null;
    const day = new Date(Math.min(Date.parse(r.lastAt), to.getTime() - 1));
    const toTimeline = () => {
      const q = new URLSearchParams(location.search);
      q.set("day", dayKey(day));
      close();
      navigate({ pathname: "/time/timeline", search: `?${q}` });
    };
    const item =
      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-surface-2";
    return (
      <>
        <div className="flex items-start gap-2 px-0.5">
          <div className="min-w-0 flex-1">
            <div className="line-clamp-2 font-semibold">{r.title}</div>
            <div className="truncate text-subtle">
              {hostName(r.hostId)} · {fmtMetric(metric, metricOf(metric, r, est))}{" "}
              {METRIC_NAME[metric].toLowerCase()}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="rounded p-0.5 text-subtle hover:bg-surface-2 hover:text-text"
          >
            <X className="size-3.5" />
          </button>
        </div>
        <div className="mt-1.5 border-t border-border pt-1">
          {r.sessionId ? (
            <Link to={`/code/${r.sessionId}`} className={item}>
              <ExternalLink className="size-3.5 text-muted" />
              Open session
            </Link>
          ) : null}
          <button type="button" className={item} onClick={toTimeline}>
            <GanttChart className="size-3.5 text-muted" />
            Show{" "}
            {day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}{" "}
            in Timeline
          </button>
        </div>
      </>
    );
  };

  const measured = `${fmtPct(ratio(s.coverage.measuredVisits, s.coverage.measuredVisits + s.coverage.estimatedVisits))} of visits measured`;
  const mixTotal = s.mix.composingMs + s.mix.reviewingMs + s.mix.decidingMs;
  const name = focused ? label(focused.key) : null;
  const pinName = pinned ? bucketTitle(time.kind, pinned.from) : null;
  // The headline numbers follow what the pointer is on: a tile, a day, a table row; else the
  // focused project, else the range.
  const groupSeries = (g: string) => ({
    att: s.buckets.map(
      (b) => ((b.attentionMs[g] ?? 0) + (est ? (b.estimatedAttentionMs[g] ?? 0) : 0)) / unit,
    ),
    ag: s.buckets.map((b) => (b.agentMsByGroup[g] ?? 0) / unit),
  });
  const rangeSpark = {
    att: ts.up[0]!.values.map((v, i) => v + ts.up[1]!.values[i]!),
    ag: ts.down[0]!.values,
  };
  // Your attention on the pinned day, which session and project shares are taken of.
  const pinnedAtt = pinned
    ? sum(pinned.attentionMs) + (est ? sum(pinned.estimatedAttentionMs) : 0)
    : null;
  const ro: Readout = (() => {
    const row = litSession ? map.sessions.get(litSession) : undefined;
    if (row) {
      const a = metricOf("attention", row, est);
      const where = [
        hostName(row.hostId),
        `${row.visits} ${row.visits === 1 ? "visit" : "visits"}`,
        ...(row.subagent ? ["subagent"] : []),
      ].join(" \u00b7 ");
      return {
        kind: "session",
        name: row.title,
        att: a,
        agentMs: row.agentMs,
        wallMs: null,
        tokens: row.tokens ? tokensOf(row.tokens) : null,
        cacheHit: row.tokens ? cacheHit(row.tokens) : null,
        waitMs: row.contendedWaitMs,
        awayMs: row.awayWaitMs,
        cost: row.apiCostUsd,
        sub: null,
        attSpark: undefined,
        agSpark: undefined,
        attDetail: `${fmtPct(ratio(a, pinnedAtt ?? all))} of your ${fmtHm(pinnedAtt ?? all)}${pinName ? ` on ${pinName}` : ""}`,
        agDetail: where,
      };
    }
    if (bucket !== null && s.buckets[bucket]) {
      const b = s.buckets[bucket]!;
      const p = focused?.key ?? null;
      const a = p
        ? (b.attentionMs[p] ?? 0) + (est ? (b.estimatedAttentionMs[p] ?? 0) : 0)
        : sum(b.attentionMs) + (est ? sum(b.estimatedAttentionMs) : 0);
      const agentMs = p ? (b.agentMsByGroup[p] ?? 0) : b.agentMs;
      const wallMs = (p ? b.agentWallMsByGroup?.[p] : b.agentWallMs) ?? null;
      const title = bucketTitle(time.kind, b.from);
      return {
        kind: "bucket",
        name: p ? `${title}, ${name}` : title,
        att: a,
        agentMs,
        wallMs,
        tokens: p ? (b.tokensByGroup?.[p] ?? null) : b.tokens ? tokensOf(b.tokens) : null,
        cacheHit: p || !b.tokens ? null : cacheHit(b.tokens),
        waitMs: p ? null : b.contendedWaitMs,
        awayMs: null,
        cost: p ? (b.costByGroup?.[p] ?? null) : b.apiCostUsd,
        sub: null,
        attSpark: undefined,
        agSpark: undefined,
        attDetail: `${fmtPct(ratio(a, att))} of the range's ${fmtHm(att)}`,
        agDetail: wallMs !== null ? `${fmtHm(wallMs)} wall-clock` : undefined,
      };
    }
    if (byModel && mapSrc) {
      const key = tile ? (tile.kind === "leaf" ? tile.key : tile.group) : hover;
      const m = key ? modelAmounts(mapSrc, key) : null;
      if (m) {
        return {
          kind: "model",
          name: m.label,
          att: null,
          agentMs: null,
          wallMs: null,
          tokens: m.tokens,
          cacheHit: m.cacheHit,
          waitMs: null,
          awayMs: null,
          cost: m.cost,
          sub: null,
          attSpark: undefined,
          agSpark: undefined,
          attDetail: "not split by model",
          agDetail: "not split by model",
        };
      }
    }
    const g = byModel ? null : ((tile ? tile.group : hover) ?? null);
    const subject = g !== null ? s.groups.find((x) => x.key === g) : focused;
    if (subject) {
      const k = subject.key;
      const tt = subject.totals;
      const amounts: Amounts = pinned ? (map.amounts.get(k) ?? ZERO) : tt;
      const a = metricOf("attention", amounts, est);
      const wallMs = pinned ? (pinned.agentWallMsByGroup?.[k] ?? null) : tt.agentWallMs;
      const series = groupSeries(k);
      return {
        kind: "project",
        name: pinned ? `${label(k)}, ${pinName}` : label(k),
        att: a,
        agentMs: amounts.agentMs,
        wallMs,
        tokens: pinned
          ? (pinned.tokensByGroup?.[k] ?? null)
          : tt.tokens
            ? tokensOf(tt.tokens)
            : null,
        cacheHit: pinned ? null : cacheHit(tt.tokens),
        waitMs: amounts.contendedWaitMs,
        awayMs: pinned ? null : tt.awayWaitMs,
        cost: amounts.apiCostUsd,
        sub: pinned ? null : tt.subscriptionCostUsd,
        attSpark: series.att,
        agSpark: series.ag,
        attDetail: `${fmtPct(ratio(a, pinned ? sum(pinned.attentionMs) + (est ? sum(pinned.estimatedAttentionMs) : 0) : all))} of your ${fmtHm(pinned ? sum(pinned.attentionMs) + (est ? sum(pinned.estimatedAttentionMs) : 0) : all)}`,
        agDetail: pinned
          ? wallMs !== null
            ? `${fmtHm(wallMs)} wall-clock`
            : undefined
          : `${fmtHm(tt.agentWallMs)} wall-clock \u00b7 ${fmtPct(ratio(tt.unattendedAgentMs, tt.agentMs))} unattended`,
      };
    }
    const tt = s.totals;
    return {
      kind: "range",
      name: null,
      att: all,
      agentMs: tt.agentMs,
      wallMs: tt.agentWallMs,
      tokens: tokensOf(tt.tokens),
      cacheHit: cacheHit(tt.tokens),
      waitMs: tt.contendedWaitMs,
      awayMs: tt.awayWaitMs,
      cost: tt.apiCostUsd,
      sub: tt.subscriptionCostUsd,
      attSpark: rangeSpark.att,
      agSpark: rangeSpark.ag,
      attDetail: `${fmtDelta(all, attentionOf(s.previous, est)) ?? "no change"} vs the range before \u00b7 ${measured}`,
      agDetail: `${fmtHm(tt.agentWallMs)} wall-clock \u00b7 ${fmtPct(ratio(tt.unattendedAgentMs, tt.agentMs))} unattended`,
    };
  })();
  const named = (base: string) => (ro.name ? `${base} \u00b7 ${ro.name}` : base);
  const sortHead = (m: Metric, text: ReactNode, title?: string) => (
    <th
      className={cn(TH, m === metric && "font-semibold text-text")}
      title={title}
      aria-sort={m === metric ? "descending" : undefined}
    >
      <button type="button" onClick={() => setMetric(m)} className="hover:text-text">
        {text}
      </button>
    </th>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Stats>
        <Stat
          label={named("Attention")}
          value={ro.att === null ? "\u2013" : fmtHm(ro.att)}
          color={INK.you}
          selected={metric === "attention"}
          onSelect={() => setMetric("attention")}
          spark={ro.attSpark}
          detail={ro.attDetail}
        />
        <Stat
          label={named("Agent-hours")}
          value={ro.agentMs === null ? "\u2013" : fmtHm(ro.agentMs)}
          unit={
            ro.wallMs && ro.agentMs !== null
              ? `${fmtX(ratio(ro.agentMs, ro.wallMs))} parallel`
              : undefined
          }
          color={INK.agents}
          selected={metric === "agents"}
          onSelect={() => setMetric("agents")}
          spark={ro.agSpark}
          detail={ro.agDetail}
        />
        <Stat
          label={named("Leverage")}
          value={
            ro.agentMs === null || ro.att === null ? "\u2013" : fmtLeverage(ro.agentMs, ro.att)
          }
          detail={`agent-hours per hour of your attention${
            ro.att && ro.cost
              ? ` \u00b7 ${fmtUsd(ro.cost / (ro.att / 3_600_000))} per hour of you`
              : ""
          }`}
        />
        <Stat
          label={named("Waiting on you")}
          value={ro.waitMs === null ? "\u2013" : fmtHm(ro.waitMs)}
          color={INK.wait}
          selected={metric === "waiting"}
          onSelect={() => setMetric("waiting")}
          spark={ro.kind === "range" ? s.buckets.map((b) => b.contendedWaitMs) : undefined}
          detail={
            ro.waitMs === null
              ? ro.kind === "model"
                ? "not split by model"
                : "not split by project within a day"
              : `while you were in another Pi session${ro.awayMs !== null ? ` \u00b7 ${fmtHm(ro.awayMs)} more while away from Pi` : ""}`
          }
        />
        <Stat
          label={named("Cost")}
          value={ro.cost === null ? "\u2013" : fmtUsd(ro.cost)}
          unit="API-equivalent"
          selected={metric === "cost"}
          onSelect={() => setMetric("cost")}
          spark={ro.kind === "range" ? s.buckets.map((b) => b.apiCostUsd) : undefined}
          detail={
            ro.cost === null
              ? "not split by project within a day"
              : ro.sub
                ? `${fmtUsd(ro.sub)} subscription share`
                : ro.kind === "range"
                  ? "set plan fees with Plan fees"
                  : undefined
          }
        />
        <Stat
          label={named("Tokens")}
          value={ro.tokens === null ? "\u2013" : fmtTokens(ro.tokens)}
          selected={metric === "tokens"}
          onSelect={() => setMetric("tokens")}
          spark={
            ro.kind === "range"
              ? s.buckets.map((b) => (b.tokens ? tokensOf(b.tokens) : 0))
              : undefined
          }
          detail={
            ro.cacheHit !== null ? `${fmtPct(ro.cacheHit)} of input from the cache` : undefined
          }
        />
      </Stats>
      <div className={cn("grid min-h-0 flex-1", "grid-cols-[minmax(0,11fr)_minmax(0,9fr)]")}>
        <div className={cn("grid min-h-0", "grid-rows-[minmax(0,3fr)_minmax(0,2fr)_auto]")}>
          <Section
            title={
              byModel ? (
                <span className="inline-flex items-center gap-1">
                  {modelZoom ? (
                    <>
                      <button
                        type="button"
                        className="font-normal text-muted hover:text-text hover:underline"
                        onClick={() => time.set({ zm: null })}
                        title="Back to every model (Esc)"
                      >
                        All models
                      </button>
                      <ChevronRight className="size-3.5 text-subtle" />
                      {modelLabel(modelZoom)}
                    </>
                  ) : (
                    "Where it went"
                  )}
                </span>
              ) : focused ? (
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    className="font-normal text-muted hover:text-text hover:underline"
                    onClick={() => time.focus(null)}
                    title="Back to every project (Esc)"
                  >
                    All projects
                  </button>
                  <ChevronRight className="size-3.5 text-subtle" />
                  <ProjectTile id={focused.key} name={name ?? ""} className="mr-0.5" />
                  {name}
                </span>
              ) : (
                "Where it went"
              )
            }
            hint={`${METRIC_NAME[metric]}${pinName ? "" : ", the whole range"}${
              byModel
                ? `, by model and effort level${name ? `, ${name}` : ""}`
                : focused
                  ? ", by Pi session"
                  : ", by project and Pi session"
            }`}
            actions={
              // As tall as the Group by switch, so the map keeps its size when the switch comes and goes.
              <span className="flex min-h-6 items-center gap-2">
                {money ? (
                  <fieldset className="m-0 inline-flex items-center gap-1.5 border-0 p-0 text-xs text-muted">
                    Group by
                    <span className="inline-flex gap-0.5 rounded-lg bg-surface-2 p-0.5">
                      {(["project", "model"] as const).map((g) => (
                        <button
                          key={g}
                          type="button"
                          aria-pressed={grouping === g}
                          onClick={() => time.set({ g: g === "model" ? "model" : null, zm: null })}
                          className={cn(
                            "rounded-md px-2 py-0.5 text-xs",
                            grouping === g
                              ? "bg-surface text-text shadow-sm"
                              : "text-muted hover:text-text",
                          )}
                        >
                          {g === "model" ? "Model" : "Project"}
                        </button>
                      ))}
                    </span>
                  </fieldset>
                ) : null}
                {metric === "attention" && est ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                    <i
                      aria-hidden
                      className="inline-block size-2.5 rounded-[2px] border border-border"
                      style={{ background: SOFT_KEY }}
                    />
                    Estimated
                  </span>
                ) : null}
                {pinName ? (
                  <button
                    type="button"
                    onClick={() => setPin(null)}
                    className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-surface-2 py-0.5 pr-1.5 pl-2.5 text-xs font-medium hover:bg-surface-3"
                    title="Show the whole range again"
                  >
                    {pinName}
                    <X className="size-3 text-muted" />
                  </button>
                ) : null}
              </span>
            }
          >
            <Treemap
              groups={map.groups}
              zoom={byModel ? modelZoom : (focused?.key ?? null)}
              loading={!byModel && sessionsLoading}
              view={`${rangeKey}|${grouping}|${metric}|${est}|${pin ?? ""}`}
              lit={hover}
              onLit={setHover}
              onTile={setTile}
              litLeaf={focused && !byModel ? litSession : null}
              format={(v) => fmtMetric(metric, v)}
              tip={tileTip}
              menu={byModel ? undefined : tileMenu}
              onGroup={(k) => {
                setHover(null);
                if (byModel) time.set({ zm: k });
                else time.focus(k);
              }}
              onZoomOut={() => (byModel ? time.set({ zm: null }) : time.focus(null))}
              empty={
                mapFailed
                  ? "Could not load this breakdown."
                  : byModel && !mapSrc
                    ? "Loading\u2026"
                    : `No ${METRIC_NAME[metric].toLowerCase()} ${pinName ? `on ${pinName}` : "in this range"}${name ? ` for ${name}` : ""}.`
              }
            />
          </Section>
          <Section
            title={time.kind === "day" ? "Hour by hour" : "Day by day"}
            hint={`${daily.upName.toLowerCase()} above, ${daily.downName.toLowerCase()} below${
              daily.downCore ? ` with ${money ? "cache reads" : "wall-clock"} inside` : ""
            }${
              money ? "" : `, ${time.kind === "day" ? "minutes per hour" : "hours per day"}`
            } \u00b7 click a bar to pin the map to it`}
            className="border-t border-border"
            actions={
              lit && (money ? daily.upHighlight || daily.downHighlight : true) ? (
                <Key color={litColor ?? INK.you}>{byModel ? modelLabel(lit) : label(lit)}</Key>
              ) : (
                [...daily.upKey, ...daily.downKey].map((k) => (
                  <Key key={k.label} color={k.color}>
                    {k.label}
                  </Key>
                ))
              )
            }
          >
            <MirrorBars
              labels={labels}
              every={every}
              until={until}
              up={daily.up}
              down={daily.down}
              upHighlight={daily.upHighlight}
              downHighlight={daily.downHighlight}
              downCore={daily.downCoreLit ?? daily.downCore}
              upName={daily.upName}
              downName={daily.downName}
              format={daily.format}
              formatDown={daily.formatDown}
              hovered={bucket}
              onHover={setBucket}
              pinned={pin}
              onPin={setPin}
              tip={tip}
            />
          </Section>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border px-4 py-2.5 text-xs text-muted">
            <span className="font-semibold text-text">How you worked</span>
            {mixTotal > 0 ? (
              <span className="flex items-center gap-3">
                <span
                  aria-hidden
                  className="flex h-2 w-28 overflow-hidden rounded-full bg-surface-2"
                >
                  <span
                    style={{
                      width: `${ratio(s.mix.composingMs, mixTotal) * 100}%`,
                      background: MIX.composing,
                    }}
                  />
                  <span
                    style={{
                      width: `${ratio(s.mix.reviewingMs, mixTotal) * 100}%`,
                      background: MIX.reviewing,
                    }}
                  />
                  <span
                    style={{
                      width: `${ratio(s.mix.decidingMs, mixTotal) * 100}%`,
                      background: MIX.deciding,
                    }}
                  />
                </span>
                <Key color={MIX.composing}>Composing {fmtHm(s.mix.composingMs)}</Key>
                <Key color={MIX.reviewing}>Reviewing {fmtHm(s.mix.reviewingMs)}</Key>
                <Key color={MIX.deciding}>Deciding {fmtHm(s.mix.decidingMs)}</Key>
                <span>Watching {fmtHm(s.mix.watchingMs)}, not counted</span>
              </span>
            ) : (
              <span>
                No measured visits in this range: attention here is estimated from prompt timing.
              </span>
            )}
            <span className="tabular-nums">
              {s.sittings.count} sittings, median {fmtHm(s.sittings.medianMs)}
            </span>
            <span className="tabular-nums">
              {s.visits.count} visits, median {fmtHm(s.visits.medianMs)}
            </span>
            <span className="tabular-nums">{s.switchesPerHour.toFixed(1)} switches an hour</span>
          </div>
        </div>
        <div className={cn("flex min-h-0 flex-col", "border-l border-border")}>
          {byModel ? (
            mapSrc ? (
              <EffortMatrix
                s={mapSrc}
                measure={metric === "tokens" ? "tokens" : "cost"}
                lit={hover}
                onLit={setHover}
                onOpen={(k) => time.set({ zm: k })}
                actions={<PlanActions s={s} reload={reload} />}
              />
            ) : (
              <Section title="Models \u00d7 effort" hint="loading\u2026">
                <div />
              </Section>
            )
          ) : focused ? (
            <SessionsTable
              time={time}
              name={name ?? ""}
              metric={metric}
              lit={litSession}
              fromMap={tile?.kind === "leaf"}
              onLit={setRowHover}
              actions={<PlanActions s={s} reload={reload} />}
              window={[from, to]}
              windowName={pinName}
            />
          ) : (
            <Section
              title="Projects"
              hint={`by ${METRIC_NAME[metric].toLowerCase()} \u00b7 select one to focus every page on it`}
              actions={<PlanActions s={s} reload={reload} />}
              bodyClassName="overflow-y-auto px-0 pb-0"
            >
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th className={TH}>Project</th>
                    {sortHead("attention", "Attention")}
                    {sortHead("agents", "Agent-hours")}
                    <th
                      className={TH}
                      title="Time at least one of the project's agents was running, overlaps counted once"
                    >
                      Wall-clock
                    </th>
                    {sortHead(
                      "waiting",
                      "Waiting on you",
                      "Agents waiting on you while you were in another Pi session; each wait counts up to 30 minutes",
                    )}
                    {sortHead("cost", "Cost")}
                    {sortHead("tokens", "Tokens")}
                  </tr>
                </thead>
                <tbody ref={tbody} onPointerLeave={() => setHover(null)}>
                  {ranked.map((g) => {
                    const a = attentionOf(g.totals, est);
                    const n = label(g.key);
                    return (
                      <tr
                        key={g.key}
                        data-flip={g.key}
                        onPointerEnter={() => setHover(g.key)}
                        onClick={() => {
                          setHover(null);
                          time.focus(g.key);
                        }}
                        className={cn(
                          "cursor-pointer transition-opacity",
                          hover === g.key && "bg-surface-2",
                          hover && hover !== g.key && "opacity-50",
                        )}
                      >
                        <td className={cn(TD, "w-full max-w-0 truncate")}>
                          <ProjectTile id={g.key} name={n} className="mr-2" />
                          <button type="button" title={`Focus every view on ${n}`}>
                            {n}
                          </button>
                        </td>
                        <td className={TD}>
                          <BarCell value={a} max={maxA} color={INK.you}>
                            {fmtHm(a)}
                          </BarCell>
                        </td>
                        <td className={TD}>
                          <BarCell value={g.totals.agentMs} max={maxG} color={INK.agents}>
                            {fmtHm(g.totals.agentMs)}
                          </BarCell>
                        </td>
                        <td
                          className={TD}
                          title={
                            g.totals.agentWallMs > 0
                              ? `${fmtX(ratio(g.totals.agentMs, g.totals.agentWallMs))} parallel`
                              : undefined
                          }
                        >
                          {fmtHm(g.totals.agentWallMs)}
                        </td>
                        <td className={TD}>{fmtHm(g.totals.contendedWaitMs)}</td>
                        <td className={TD}>{fmtUsd(g.totals.apiCostUsd)}</td>
                        <td className={TD}>{fmtTokens(tokensOf(g.totals.tokens))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function SessionsTable({
  time,
  name,
  metric,
  lit,
  fromMap,
  onLit,
  actions,
  window: [from, to],
  windowName,
}: {
  time: TimeState;
  name: string;
  metric: Metric;
  /** The session lit here and in the map. */
  lit: string | null;
  /** The map lit it: bring its row into view. */
  fromMap: boolean;
  onLit: (key: string | null) => void;
  actions?: ReactNode;
  /** The stretch the map shows: the range, or the pinned day. */
  window: [Date, Date];
  windowName: string | null;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  useEffect(() => {
    if (!fromMap || !lit) return;
    const row = body.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(lit)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [lit, fromMap]);
  const res = useLedgerSessions(from, to, time.scopeId, time.project);
  const hostName = useHostName();
  const est = time.estimated;
  return (
    <Section
      title={
        <button
          type="button"
          className="inline-flex items-center gap-1.5 hover:underline"
          onClick={() => time.focus(null)}
        >
          <ArrowLeft className="size-3.5" />
          All projects
        </button>
      }
      hint={`Pi sessions in ${name}${windowName ? ` on ${windowName}` : ""}, by ${METRIC_NAME[metric].toLowerCase()}`}
      actions={actions}
      bodyClassName="overflow-y-auto px-0 pb-0"
    >
      <Gate res={res} label="sessions">
        {(d) => {
          const maxA = Math.max(...d.sessions.map((r) => metricOf("attention", r, est)), 0);
          const maxG = Math.max(...d.sessions.map((r) => r.agentMs), 0);
          const rows = [...d.sessions].sort(
            (a, b) => metricOf(metric, b, est) - metricOf(metric, a, est),
          );
          const th = (m: Metric | null, text: string) => (
            <th className={cn(TH, m === metric && "font-semibold text-text")}>
              {m ? (
                <button
                  type="button"
                  onClick={() => time.set({ by: m === "attention" ? null : m })}
                  className="hover:text-text"
                >
                  {text}
                </button>
              ) : (
                text
              )}
            </th>
          );
          return (
            <table className={TABLE}>
              <thead>
                <tr>
                  {th(null, "Pi session")}
                  {th("attention", "Attention")}
                  {th("agents", "Agent-hours")}
                  {th("waiting", "Waited")}
                  {th("cost", "Cost")}
                  {th("tokens", "Tokens")}
                </tr>
              </thead>
              <tbody ref={body} onPointerLeave={() => onLit(null)}>
                {rows.map((r) => {
                  const a = metricOf("attention", r, est);
                  return (
                    <tr
                      key={r.sessionKey}
                      data-key={r.sessionKey}
                      onPointerEnter={() => onLit(r.sessionKey)}
                      className={cn(
                        "transition-opacity",
                        lit === r.sessionKey && "bg-surface-2",
                        lit && lit !== r.sessionKey && "opacity-50",
                      )}
                    >
                      <td className={cn(TD, "max-w-0 w-full")}>
                        <span className="block truncate" title={r.title}>
                          {r.sessionId ? (
                            <Link to={`/code/${r.sessionId}`} className="hover:underline">
                              {r.title}
                            </Link>
                          ) : (
                            r.title
                          )}
                        </span>
                        <span className="block truncate text-xs text-subtle">
                          {hostName(r.hostId)} · {r.visits} {r.visits === 1 ? "visit" : "visits"}
                          {r.subagent
                            ? " \u00b7 subagent"
                            : r.visits === 0
                              ? " \u00b7 unattended"
                              : ""}
                        </span>
                      </td>
                      <td className={TD}>
                        <BarCell value={a} max={maxA} color={INK.you}>
                          {fmtHm(a)}
                        </BarCell>
                      </td>
                      <td className={TD}>
                        <BarCell value={r.agentMs} max={maxG} color={INK.agents}>
                          {fmtHm(r.agentMs)}
                        </BarCell>
                      </td>
                      <td className={TD}>{fmtHm(r.contendedWaitMs)}</td>
                      <td className={TD}>{fmtUsd(r.apiCostUsd)}</td>
                      <td className={TD}>{r.tokens ? fmtTokens(tokensOf(r.tokens)) : "\u2013"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          );
        }}
      </Gate>
    </Section>
  );
}

/** The subscriptions' limits and the plans' fees, in popovers beside the tables. */
function PlanActions({ s, reload }: { s: LedgerSummary; reload: () => void }) {
  return (
    <>
      <Limits />
      <PlanFees s={s} reload={reload} />
    </>
  );
}

function Limits() {
  const [open, setOpen] = useState(false);
  const warning = useQuotaWarning();
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Subscription limits"
      align="end"
      className="max-h-[70vh] w-[28rem] overflow-y-auto"
      trigger={(p) => (
        <Button {...p} variant="ghost" size="sm">
          Limits
          {warning && (
            <span className="size-1.5 rounded-full bg-warning">
              <span className="sr-only"> (one runs out before it resets)</span>
            </span>
          )}
        </Button>
      )}
    >
      <QuotaWindows />
    </Popover>
  );
}

function PlanFees({ s, reload }: { s: LedgerSummary; reload: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Plan fees"
      align="end"
      className="w-[28rem]"
      trigger={(p) => (
        <Button {...p} variant="ghost" size="sm">
          Plan fees
        </Button>
      )}
    >
      <Plans s={s} reload={reload} compact />
    </Popover>
  );
}
