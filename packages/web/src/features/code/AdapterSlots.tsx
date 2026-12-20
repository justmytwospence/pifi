import {
  type ContributionPlacement,
  type Panel,
  type TrackerIcon,
  type TrackerRole,
  type TrackerTone,
  trackerText,
} from "@pifi/protocol";
import {
  BookOpen,
  Bot,
  ChevronDown,
  Clock,
  Eye,
  GitBranch,
  Hammer,
  ListChecks,
  type LucideIcon,
  Map as MapIcon,
  MessageCircle,
  Shield,
  SquareTerminal,
  Zap,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { Sheet } from "../../components/ui/Overlay";
import { Popover, type PopoverTriggerProps } from "../../components/ui/Popover";
import { Spinner } from "../../components/ui/Spinner";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../sync/api";
import { useContributions, useSyncStore } from "../../sync/store";
import { HostActivityContent } from "../host-activity/HostActivity";
import { AdapterPanel, isAdapterViewStale } from "./AdapterPanel";
import { toastOutcome } from "./adapterActions";
import { codeApi } from "./api";
import { useCodeContext } from "./context";
import { type SessionContext, useSessionContext } from "./hooks";
import { isLive } from "./model";

export function useAdapterSlot(
  sessionId: string | null | undefined,
  placement: ContributionPlacement,
): Panel[] {
  return useContributions(sessionId).filter((p) => p.contribution?.placement === placement);
}

export function trackerRole(panel: Panel): TrackerRole {
  return panel.contribution?.tracker?.role ?? "activity";
}

export function useFooterTrackers(sessionId: string | null | undefined): {
  activity: Panel[];
  controls: Panel[];
  metrics: Panel[];
} {
  const panels = useAdapterSlot(sessionId, "composer.tracker");
  const activity: Panel[] = [];
  const controls: Panel[] = [];
  const metrics: Panel[] = [];
  for (const p of panels) {
    const role = trackerRole(p);
    if (role === "control") controls.push(p);
    else if (role === "metric") metrics.push(p);
    else activity.push(p);
  }
  return { activity, controls, metrics };
}

/** Navigator/sidebar and composer contributions only render for the selected session. */
export function AdapterSlot({
  sessionId,
  placement,
  nowrap,
  chip,
}: {
  sessionId: string | null | undefined;
  placement: "sidebar.header" | "sidebar.footer" | "composer.pill";
  /** Composer pills: one line, no separators (the phone's scrolling footer). */
  nowrap?: boolean;
  /** Composer pills: draw each as a filled chip. */
  chip?: boolean;
}) {
  const panels = useAdapterSlot(sessionId, placement);
  const session = useSyncStore((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const ctx = useSessionContext(session);
  if (!ctx || !panels.length) return null;
  if (placement === "composer.pill")
    return (
      <section
        aria-label="Adapter pills"
        // `contents` must stand alone: beside `inline-flex` the latter wins and the row can't wrap.
        className={
          nowrap ? "contents" : "inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
        }
      >
        {panels.map((p, i) => (
          <Fragment key={JSON.stringify([p.adapterId, p.contribution?.id])}>
            {i > 0 && !nowrap && (
              <span aria-hidden className="text-xs text-subtle/60 select-none">
                ·
              </span>
            )}
            <AdapterPill ctx={ctx} panel={p} chip={chip} />
          </Fragment>
        ))}
      </section>
    );
  return (
    <section
      aria-label={placement === "sidebar.header" ? "Adapter header" : "Adapter footer"}
      className="flex max-h-72 min-w-0 shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain border-t border-border px-2 py-2"
    >
      {panels.map((p) => (
        <AdapterPanel key={JSON.stringify([p.adapterId, p.contribution?.id])} ctx={ctx} panel={p} />
      ))}
    </section>
  );
}

const TRACKER_DOT = {
  idle: "bg-subtle",
  ok: "bg-success",
  error: "bg-danger",
  attention: "bg-warning",
} as const;

const TRACKER_ICON: Record<TrackerIcon, LucideIcon> = {
  hammer: Hammer,
  map: MapIcon,
  "message-circle": MessageCircle,
  "list-checks": ListChecks,
  shield: Shield,
  zap: Zap,
  eye: Eye,
  bot: Bot,
  terminal: SquareTerminal,
  "git-branch": GitBranch,
  "book-open": BookOpen,
  clock: Clock,
};

/** The icon for a tracker's `icon` name, or null without one. */
export function trackerIconFor(icon?: TrackerIcon): LucideIcon | null {
  return icon ? TRACKER_ICON[icon] : null;
}

/**
 * Soft fill, coloured text and a border in the tone; `neutral` and absent keep the default chip.
 * The border stays: where a theme's soft fill is close to the page, a toned chip would otherwise
 * lose its outline and read as bare text beside its outlined neighbours.
 */
export const TRACKER_TONE: Record<TrackerTone, string> = {
  neutral: "",
  accent: "border-accent/30 bg-accent-soft text-accent hover:border-accent/50 hover:bg-accent-soft",
  info: "border-info/30 bg-info-soft text-info hover:border-info/50 hover:bg-info-soft",
  success:
    "border-success/30 bg-success-soft text-success hover:border-success/50 hover:bg-success-soft",
  warning:
    "border-warning/30 bg-warning-soft text-warning hover:border-warning/50 hover:bg-warning-soft",
  danger: "border-danger/30 bg-danger-soft text-danger hover:border-danger/50 hover:bg-danger-soft",
};

/** The class that lets a toned chip's title take the tone's colour. */
const titleColor = (tone?: TrackerTone) =>
  tone && tone !== "neutral" ? "text-current" : "text-text";

/** A spinner while running, else the icon, then the status dot. */
function TrackerLead({
  status,
  icon,
  idleDot,
}: {
  status?: keyof typeof TRACKER_DOT | "running";
  icon?: TrackerIcon;
  idleDot: boolean;
}) {
  if (status === "running") return <Spinner className="size-3 text-info" />;
  const Icon = trackerIconFor(icon);
  const dot =
    status && (idleDot || status !== "idle") ? (
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TRACKER_DOT[status])} />
    ) : null;
  return (
    <>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
      {dot}
    </>
  );
}

const TRACKER_PRIORITY: Record<string, number> = {
  error: 0,
  running: 1,
  attention: 2,
  idle: 3,
  ok: 4,
};

function priorityOf(panel: Panel): number {
  const status = panel.contribution?.tracker?.status;
  return status ? (TRACKER_PRIORITY[status] ?? 5) : 5;
}

/** What a row item above the composer is, which picks how it is drawn. */
export type ComposerRowKind = "control" | "activity" | "metric" | "pill";
const KIND_RANK: Record<ComposerRowKind, number> = { control: 0, activity: 1, metric: 2, pill: 3 };

/**
 * The row above the composer, in display order: each contribution's `order` (its priority, like a
 * nice value: lower first, default 0), so a plugin can put what matters most where a phone's
 * scrolling row shows it without a swipe; then controls, work trackers (the most urgent status
 * first), metrics and pills; then the adapter and contribution IDs.
 */
export function composerRow(
  trackers: Panel[],
  pills: Panel[],
): { kind: ComposerRowKind; panel: Panel }[] {
  const role = (p: Panel): ComposerRowKind => {
    const r = trackerRole(p);
    return r === "control" ? "control" : r === "metric" ? "metric" : "activity";
  };
  const items = [
    ...trackers.map((panel) => ({ kind: role(panel), panel })),
    ...pills.map((panel) => ({ kind: "pill" as const, panel })),
  ];
  const urgency = (x: { kind: ComposerRowKind; panel: Panel }) =>
    x.kind === "activity" ? priorityOf(x.panel) : 0;
  return items
    .map((item, i) => ({ item, i }))
    .sort(
      (a, b) =>
        (a.item.panel.contribution?.order ?? 0) - (b.item.panel.contribution?.order ?? 0) ||
        KIND_RANK[a.item.kind] - KIND_RANK[b.item.kind] ||
        urgency(a.item) - urgency(b.item) ||
        a.i - b.i,
    )
    .map((x) => x.item);
}

/** Every tracker, control, metric and pill above the composer, in one ordered row. */
export function ComposerTrackerRow({ sessionId }: { sessionId: string }) {
  const trackers = useAdapterSlot(sessionId, "composer.tracker");
  const pills = useAdapterSlot(sessionId, "composer.pill");
  const session = useSyncStore((s) => s.sessions[sessionId]);
  const ctx = useSessionContext(session);
  if (!ctx) return null;
  return (
    <section aria-label="Trackers" className="contents">
      {composerRow(trackers, pills).map(({ kind, panel }) => {
        const key = JSON.stringify([panel.adapterId, panel.contribution?.id]);
        if (kind === "control") return <FooterControlChip key={key} ctx={ctx} panel={panel} />;
        if (kind === "metric") return <FooterMetricItem key={key} ctx={ctx} panel={panel} chip />;
        if (kind === "pill") return <AdapterPill key={key} ctx={ctx} panel={panel} chip />;
        return <TrackerPill key={key} ctx={ctx} panel={panel} />;
      })}
    </section>
  );
}

function QuickActionButton({
  ctx,
  panel,
  action,
}: {
  ctx: SessionContext;
  panel: Panel;
  action: NonNullable<NonNullable<Panel["contribution"]>["tracker"]>["quickAction"];
}) {
  const [busy, setBusy] = useState(false);
  if (!action) return null;
  const stale = isAdapterViewStale(panel.adapterGeneration, ctx.session.adapterGeneration);
  const disabled =
    busy ||
    stale ||
    ctx.session.readOnly ||
    ctx.session.archivedAt !== null ||
    ctx.link !== "connected";
  const run = async () => {
    if (disabled) return;
    setBusy(true);
    try {
      toastOutcome(
        await codeApi.adapterAction(
          ctx.session.id,
          panel.adapterId,
          action.id,
          undefined,
          panel.adapterGeneration,
        ),
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void run()}
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded-full px-2 text-caption font-medium transition-colors disabled:opacity-50",
        action.tone === "danger"
          ? "text-danger hover:bg-danger-soft"
          : action.tone === "primary"
            ? "text-accent hover:bg-accent-soft"
            : "text-muted hover:bg-surface-2 hover:text-text",
      )}
    >
      {action.label}
    </button>
  );
}

function DetailSurface({
  ctx,
  panel,
  open,
  onOpenChange,
  trigger,
}: {
  ctx: SessionContext;
  panel: Panel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: (p?: Partial<PopoverTriggerProps>) => React.ReactNode;
}) {
  const { mobile } = useCodeContext();
  const [hostViewFor, setHostViewFor] = useState<string>();
  const identity = JSON.stringify([ctx.session.hostId, ctx.session.nativeHandle?.sessionId]);
  const hostView = hostViewFor === identity;
  const canShowHost =
    panel.contribution?.placement === "composer.tracker" &&
    trackerRole(panel) === "activity" &&
    isLive(ctx.session) &&
    ctx.link === "connected";
  useEffect(() => {
    if (!open || !canShowHost || hostViewFor !== identity) setHostViewFor(undefined);
  }, [open, canShowHost, hostViewFor, identity]);
  const content =
    hostView && open && canShowHost ? (
      <>
        <button
          type="button"
          className="mb-3 text-accent hover:underline"
          onClick={() => setHostViewFor(undefined)}
        >
          Back
        </button>
        <HostActivityContent
          hostId={ctx.session.hostId}
          nativeSessionId={ctx.session.nativeHandle?.sessionId}
        />
      </>
    ) : (
      <>
        <AdapterPanel
          ctx={ctx}
          panel={panel}
          bare
          hideTitle={mobile}
          onEffect={() => onOpenChange(false)}
        />
        {canShowHost && (
          <button
            type="button"
            className="mt-3 text-accent hover:underline"
            onClick={() => setHostViewFor(identity)}
          >
            Host queue
          </button>
        )}
      </>
    );
  const changeOpen = (next: boolean) => {
    if (!next) setHostViewFor(undefined);
    onOpenChange(next);
  };
  if (mobile) {
    return (
      <>
        {trigger({
          onClick: () => changeOpen(true),
          "aria-haspopup": "dialog",
          "aria-expanded": open,
        })}
        <Sheet
          open={open}
          onClose={() => changeOpen(false)}
          title={hostView ? "Host queue" : panel.title}
        >
          {content}
        </Sheet>
      </>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={changeOpen}
      side="top"
      align="start"
      label={hostView && open && canShowHost ? "Host queue" : panel.title}
      className="w-[min(28rem,calc(100vw-2rem))]"
      fitViewport
      trigger={(p) => trigger(p)}
    >
      {content}
    </Popover>
  );
}

/** A chip that says all it has to say (`tracker.detail: false`): nothing opens, so nothing is a button. */
export function isQuietTracker(panel: Panel): boolean {
  return panel.contribution?.tracker?.detail === false;
}

function QuietChip({
  ctx,
  panel,
  chip = true,
}: {
  ctx: SessionContext;
  panel: Panel;
  chip?: boolean;
}) {
  const tracker = panel.contribution?.tracker;
  const asleep = !isLive(ctx.session);
  const status = asleep && tracker?.status === "running" ? "idle" : tracker?.status;
  return (
    <span
      data-testid="tracker"
      data-status={status}
      data-quiet
      title={trackerText(panel.title, tracker)}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs text-muted",
        chip
          ? "min-h-7 shrink-0 rounded-full border border-border/80 bg-surface px-2.5 py-0.5"
          : "min-h-6 px-1 py-0.5",
        status === "error" ? "text-danger" : status === "attention" && "text-warning",
        asleep && "opacity-60",
        tracker?.tone && TRACKER_TONE[tracker.tone],
      )}
    >
      <TrackerLead status={status} icon={tracker?.icon} idleDot={false} />
      <span className={cn("shrink-0 font-medium", titleColor(tracker?.tone))}>{panel.title}</span>
      {tracker?.count && <span className="shrink-0 tabular-nums">{tracker.count}</span>}
      {tracker?.step && <span className="min-w-0 truncate">· {tracker.step}</span>}
      {status && status !== "running" && <span className="sr-only">({status})</span>}
    </span>
  );
}

function TrackerPill({ ctx, panel }: { ctx: SessionContext; panel: Panel }) {
  const [open, setOpen] = useState(false);
  // A phone shows the short form: the name and its count, without the step in progress.
  const { mobile } = useCodeContext();
  // Hooks above; a quiet chip is only a label.
  if (isQuietTracker(panel)) return <QuietChip ctx={ctx} panel={panel} />;
  const tracker = panel.contribution?.tracker;
  // What a tracker last said outlives Pi: once Pi is gone nothing is running any more.
  const asleep = !isLive(ctx.session);
  const status = asleep && tracker?.status === "running" ? "idle" : tracker?.status;
  const quick = tracker?.quickAction;
  const trigger = (
    <DetailSurface
      ctx={ctx}
      panel={panel}
      open={open}
      onOpenChange={setOpen}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          data-testid="tracker"
          data-status={status}
          title={trackerText(panel.title, tracker)}
          className={cn(
            "inline-flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border/80 bg-surface px-2.5 py-0.5 text-xs text-muted transition-colors hover:border-border-strong hover:bg-surface-2",
            mobile && "shrink-0",
            asleep && "opacity-60",
            tracker?.tone && TRACKER_TONE[tracker.tone],
          )}
        >
          <TrackerLead status={status} icon={tracker?.icon} idleDot />
          <span className={cn("shrink-0", titleColor(tracker?.tone))}>{panel.title}</span>
          {tracker?.count && <span className="shrink-0 tabular-nums">{tracker.count}</span>}
          {tracker?.step && !mobile && <span className="min-w-0 truncate">· {tracker.step}</span>}
          {status && status !== "running" && <span className="sr-only">({status})</span>}
        </button>
      )}
    />
  );
  if (!quick) return trigger;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-0.5">
      {trigger}
      <QuickActionButton ctx={ctx} panel={panel} action={quick} />
    </span>
  );
}

function FooterControlChip({ ctx, panel }: { ctx: SessionContext; panel: Panel }) {
  const [open, setOpen] = useState(false);
  // A phone shows the short form: the name and its count, without the step in progress.
  const { mobile } = useCodeContext();
  // Hooks above; a quiet chip is only a label.
  if (isQuietTracker(panel)) return <QuietChip ctx={ctx} panel={panel} />;
  const tracker = panel.contribution?.tracker;
  // What a tracker last said outlives Pi: once Pi is gone nothing is running any more.
  const asleep = !isLive(ctx.session);
  const status = asleep && tracker?.status === "running" ? "idle" : tracker?.status;
  const quick = tracker?.quickAction;
  const primary = tracker?.count ?? panel.title;
  const trigger = (
    <DetailSurface
      ctx={ctx}
      panel={panel}
      open={open}
      onOpenChange={setOpen}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          data-testid="tracker"
          data-status={status}
          title={trackerText(panel.title, tracker)}
          className={cn(
            "inline-flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border/80 bg-surface px-2.5 py-0.5 text-xs text-muted transition-colors hover:border-border-strong hover:bg-surface-2",
            mobile && "shrink-0",
            asleep && "opacity-60",
            tracker?.tone && TRACKER_TONE[tracker.tone],
          )}
        >
          <TrackerLead status={status} icon={tracker?.icon} idleDot />
          {tracker?.count && <span className="sr-only">{panel.title} </span>}
          <span className={cn("min-w-0 truncate", titleColor(tracker?.tone))}>{primary}</span>
          {tracker?.step && !mobile && (
            <span className="min-w-0 truncate text-muted">· {tracker.step}</span>
          )}
          <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
          {status && status !== "running" && <span className="sr-only">({status})</span>}
        </button>
      )}
    />
  );
  if (!quick) return trigger;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-0.5">
      {trigger}
      <QuickActionButton ctx={ctx} panel={panel} action={quick} />
    </span>
  );
}

function FooterMetricItem({
  ctx,
  panel,
  chip,
}: {
  ctx: SessionContext;
  panel: Panel;
  chip?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // A phone shows the short form: the name and its count, without the step in progress.
  const { mobile } = useCodeContext();
  if (isQuietTracker(panel)) return <QuietChip ctx={ctx} panel={panel} chip={chip} />;
  const tracker = panel.contribution?.tracker;
  // What a tracker last said outlives Pi: once Pi is gone nothing is running any more.
  const asleep = !isLive(ctx.session);
  const status = asleep && tracker?.status === "running" ? "idle" : tracker?.status;
  return (
    <DetailSurface
      ctx={ctx}
      panel={panel}
      open={open}
      onOpenChange={setOpen}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          data-testid="tracker"
          data-status={status}
          title={trackerText(panel.title, tracker)}
          className={cn(
            "inline-flex max-w-full min-w-0 items-center gap-1 text-xs transition-colors hover:bg-surface-2 hover:text-text",
            chip
              ? "min-h-7 shrink-0 rounded-full border border-border/80 bg-surface px-2.5"
              : "min-h-6 rounded px-1 py-0.5",
            status === "error"
              ? "text-danger"
              : status === "attention"
                ? "text-warning"
                : "text-muted",
            asleep && "opacity-60",
            tracker?.tone && TRACKER_TONE[tracker.tone],
          )}
        >
          <TrackerLead status={status} icon={tracker?.icon} idleDot={false} />
          <span className="shrink-0 font-medium">{panel.title}</span>
          {tracker?.count && <span className="shrink-0 tabular-nums">{tracker.count}</span>}
          {tracker?.step && !mobile && <span className="min-w-0 truncate">{tracker.step}</span>}
          {status && status !== "running" && <span className="sr-only">({status})</span>}
        </button>
      )}
    />
  );
}

/** One adapter pill in the Status Footer's telemetry row: its short text, and its panel on demand. */
const PILL_TONE = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  muted: "text-subtle",
  default: "text-text",
} as const;

function AdapterPill({ ctx, panel, chip }: { ctx: SessionContext; panel: Panel; chip?: boolean }) {
  const [open, setOpen] = useState(false);
  const node = panel.node;
  const tone =
    node?.t === "text"
      ? node.tone
      : node?.t === "progress" && node.status === "error"
        ? "danger"
        : undefined;
  const value = node?.t === "progress" ? node.value : undefined;
  const text =
    panel.node?.t === "text"
      ? panel.node.text
      : panel.node?.t === "progress"
        ? panel.node.label
        : panel.title;
  return (
    <DetailSurface
      ctx={ctx}
      panel={panel}
      open={open}
      onOpenChange={setOpen}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          title={panel.title}
          className={cn(
            "inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-text",
            chip
              ? "min-h-7 shrink-0 rounded-full border border-border/80 bg-surface px-2.5"
              : "min-h-6 rounded px-1 py-0.5",
          )}
        >
          {typeof value === "number" && (
            <span
              aria-hidden
              className="h-1 w-6 shrink-0 overflow-hidden rounded-full bg-surface-3"
            >
              <span
                className="block h-full bg-current"
                style={{ width: `${Math.round(value * 100)}%` }}
              />
            </span>
          )}
          <span className={cn("min-w-0 truncate", tone && PILL_TONE[tone])}>{text}</span>
        </button>
      )}
    />
  );
}
