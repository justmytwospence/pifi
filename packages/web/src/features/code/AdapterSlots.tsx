import {
  type ContributionPlacement,
  type Panel,
  type Session,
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
import { Fragment, useEffect, useId, useState } from "react";
import { create } from "zustand";
import { ConfirmDialog, Sheet } from "../../components/ui/Overlay";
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
import { offerSignals, shellCommandOf } from "./terminalKeys";

export function useAdapterSlot(
  sessionId: string | null | undefined,
  placement: ContributionPlacement,
): Panel[] {
  return useContributions(sessionId).filter((p) => p.contribution?.placement === placement);
}

export function trackerRole(panel: Panel): TrackerRole {
  return panel.contribution?.tracker?.role ?? "activity";
}

/** A suggested next message, or a shell command, offered for this session. */
export interface ComposerOffer {
  key: string;
  text: string;
  kind: "prompt" | "command";
  /** The raw shell command when the offer is for a terminal, else null. */
  command: string | null;
  /**
   * `composer.suggestions.v2`: input for Pi's terminal that puts the command in its editor. Without
   * it or `submit` a command can only be copied.
   */
  accept?: string;
  /** Input for Pi's terminal that submits the accepted command. */
  submit?: string;
  adapterId?: string;
  actionId?: string;
}

/** Dismissed once, dismissed wherever the offer shows (composer and terminal). */
const useDismissedOffers = create<{
  keys: ReadonlySet<string>;
  dismiss: (key: string) => void;
}>((set) => ({
  keys: new Set(),
  dismiss: (key) => set((s) => ({ keys: new Set(s.keys).add(key) })),
}));

/**
 * The offer to show: the adapter's `composer.suggestion`, else the transcript's `legacy` one.
 * One published before the extensions were reloaded is stale and not offered.
 */
export function useComposerOffer(
  session: Pick<Session, "id" | "adapterGeneration">,
  legacy?: string | null,
): { offer: ComposerOffer | null; dismiss: (key: string) => void } {
  const panels = useAdapterSlot(session.id, "composer.suggestion");
  const dismissed = useDismissedOffers((s) => s.keys);
  const dismiss = useDismissedOffers((s) => s.dismiss);
  const panel = panels.find(
    (p) =>
      p.contribution?.suggestion?.text &&
      !isAdapterViewStale(p.adapterGeneration, session.adapterGeneration),
  );
  const published = panel?.contribution?.suggestion;
  let offer: ComposerOffer | null = null;
  if (panel?.contribution && published) {
    const kind = published.kind ?? "prompt";
    const command = shellCommandOf(kind, published.text);
    offer = {
      key: JSON.stringify([
        session.id,
        panel.adapterId,
        panel.contribution.id,
        panel.updatedAt,
        published.text,
      ]),
      text: published.text,
      kind,
      command,
      ...(command === null ? {} : offerSignals(published)),
      adapterId: panel.adapterId,
      actionId: panel.contribution.actionId,
    };
  } else if (legacy) {
    const kind = legacy.startsWith("/") || /^!!?i\s/.test(legacy) ? "command" : "prompt";
    offer = {
      key: JSON.stringify([session.id, legacy]),
      text: legacy,
      kind,
      command: shellCommandOf(kind, legacy),
    };
  }
  return { offer: offer && !dismissed.has(offer.key) ? offer : null, dismiss };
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

/** A tracker that says something is wrong or waits: shown without opening the summary. */
export function isWarningTracker(panel: Panel): boolean {
  const status = panel.contribution?.tracker?.status;
  return status === "error" || status === "attention";
}

function RowItem({
  ctx,
  kind,
  panel,
}: {
  ctx: SessionContext;
  kind: ComposerRowKind;
  panel: Panel;
}) {
  if (kind === "control") return <FooterControlChip ctx={ctx} panel={panel} />;
  if (kind === "metric") return <FooterMetricItem ctx={ctx} panel={panel} chip />;
  if (kind === "pill") return <AdapterPill ctx={ctx} panel={panel} chip />;
  return <TrackerPill ctx={ctx} panel={panel} />;
}

/**
 * What plugins report and the session's settings, behind one summary above the composer.
 * Warnings show beside the summary, and only there.
 */
export function ComposerActivity({
  ctx,
  open,
  onOpenChange,
  hidden,
  settings,
}: {
  ctx: SessionContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hidden?: boolean;
  /** Model, effort and the like, shown in the opened summary. */
  settings?: React.ReactNode;
}) {
  const trackers = useAdapterSlot(ctx.session.id, "composer.tracker");
  const pills = useAdapterSlot(ctx.session.id, "composer.pill");
  const id = useId();
  const row = composerRow(trackers, pills);
  if (row.length === 0 && !settings) return null;
  const warnings = row.filter((x) => x.kind !== "pill" && isWarningTracker(x.panel));
  const rest = row.filter((x) => !warnings.includes(x));
  const running = isLive(ctx.session)
    ? rest.filter((x) => x.panel.contribution?.tracker?.status === "running").length
    : 0;
  const key = (p: Panel) => JSON.stringify([p.adapterId, p.contribution?.id]);
  return (
    <section
      aria-label="Trackers"
      data-testid="tracker-bar"
      className={cn("flex min-w-0 shrink-0 flex-col gap-1.5", hidden && "hidden")}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {(rest.length > 0 || settings) && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => onOpenChange(!open)}
            className="tap inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-text"
          >
            {running > 0 && <Spinner className="size-3 text-info" />}
            <span>Activity</span>
            {running > 0 && <span className="tabular-nums">{running} running</span>}
            <ChevronDown
              aria-hidden
              className={cn("size-3 shrink-0 opacity-60", open && "rotate-180")}
            />
          </button>
        )}
        {warnings.map(({ kind, panel }) => (
          <RowItem key={key(panel)} ctx={ctx} kind={kind} panel={panel} />
        ))}
      </div>
      {open && (rest.length > 0 || settings) && (
        <div
          id={id}
          data-testid="activity-detail"
          className="flex min-w-0 flex-wrap items-center gap-1.5"
        >
          {rest.map(({ kind, panel }) => (
            <RowItem key={key(panel)} ctx={ctx} kind={kind} panel={panel} />
          ))}
          {settings}
        </div>
      )}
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
  // The generation a destructive action was asked about: a reload withdraws the question.
  const [confirming, setConfirming] = useState<{ generation: string | undefined } | null>(null);
  if (!action) return null;
  const stale = isAdapterViewStale(panel.adapterGeneration, ctx.session.adapterGeneration);
  const disabled =
    busy ||
    stale ||
    ctx.session.readOnly ||
    ctx.session.archivedAt !== null ||
    ctx.link !== "connected";
  const asking = !!confirming && confirming.generation === panel.adapterGeneration && !stale;
  const run = async () => {
    if (disabled) return;
    setConfirming(null);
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
  const button = (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (action.tone === "danger") setConfirming({ generation: panel.adapterGeneration });
        else void run();
      }}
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
  if (action.tone !== "danger") return button;
  return (
    <>
      {button}
      <ConfirmDialog
        open={asking}
        onClose={() => setConfirming(null)}
        title={`${action.label}?`}
        description={panel.title}
        confirmLabel={action.label}
        onConfirm={() => void run()}
      />
    </>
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
