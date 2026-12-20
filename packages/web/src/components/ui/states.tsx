import {
  CircleAlert,
  History,
  Inbox,
  MessageCircleQuestion,
  Puzzle,
  RefreshCw,
  ServerOff,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";
import { cn } from "../../lib/cn";
import { formatRelative, formatTime } from "../../lib/time";
import { errorMessage } from "../../sync/api";
import type { ApiMismatch } from "../../sync/apiLevel";
import { type ConnectionState, useConnectionState, useStaleSince } from "../../sync/store";
import { Button, buttonClasses } from "./Button";
import { Spinner } from "./Spinner";

/*
 * The nine UI states every primary view implements (spec 18):
 * LoadingState, EmptyState, ReconnectingBanner, HostUnavailable,
 * InteractionPending, UnsupportedCapability, ErrorState, FatalError, and
 * toast() for successful mutations (see Toast.tsx).
 */

export type StateAction =
  | { label: string; onClick: () => void; icon?: ReactNode }
  | { label: string; to: string; icon?: ReactNode };

function ActionButton({ action, primary = true }: { action: StateAction; primary?: boolean }) {
  if ("to" in action) {
    return (
      <Link to={action.to} className={buttonClasses(primary ? "primary" : "secondary")}>
        {action.icon}
        {action.label}
      </Link>
    );
  }
  return (
    <Button variant={primary ? "primary" : "secondary"} icon={action.icon} onClick={action.onClick}>
      {action.label}
    </Button>
  );
}

function Panel({
  icon,
  title,
  children,
  actions,
  className,
  role,
}: {
  icon: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  role?: string;
}) {
  return (
    <div
      role={role}
      className={cn(
        "m-auto flex w-full max-w-md flex-col items-center gap-3 px-4 py-10 text-center",
        className,
      )}
    >
      <div className="text-muted" aria-hidden>
        {icon}
      </div>
      <h2 className="text-headline">{title}</h2>
      {children && <div className="text-subhead text-muted">{children}</div>}
      {actions && <div className="flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

/** 1. Initial loading. */
export function LoadingState({
  label = "Loading…",
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-center justify-center gap-2 px-4 py-10 text-sm text-muted",
        className,
      )}
    >
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

/**
 * A whole screen that is not there yet (the app starting, a page or a session opening): the
 * mark, breathing, in the middle of the space, with what is loading under it.
 */
export function PageLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="pifi-fade-in flex h-full min-h-[60dvh] w-full flex-col items-center justify-center gap-3 px-6"
    >
      <img src="/icon.svg" alt="" className="size-11 rounded-xl motion-safe:animate-pulse" />
      <span className="text-xs text-subtle">{label}</span>
    </div>
  );
}

const BONE = "rounded-full bg-surface-2 motion-safe:animate-pulse";
/** Widths that repeat without looking like a pattern. */
const WIDTHS = ["62%", "44%", "78%", "53%", "70%", "38%", "66%", "48%"];

/** A list that is loading, drawn as the rows it will become (the session and attention lists). */
export function ListLoading({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="pifi-fade-in flex min-w-0 flex-col">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
          key={i}
          aria-hidden
          className="flex h-[60px] min-w-0 items-center gap-3 px-2 pointer-fine:h-[52px]"
          style={{ opacity: 1 - i / (rows + 1) }}
        >
          <span className={cn(BONE, "size-3.5 shrink-0")} />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className={cn(BONE, "h-3")} style={{ width: WIDTHS[i % WIDTHS.length] }} />
            <span
              className={cn(BONE, "h-2.5 opacity-60")}
              style={{ width: WIDTHS[(i + 3) % WIDTHS.length] }}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

/** A board column that is loading, drawn as the cards it will hold. */
export function CardsLoading({ label, cards = 4 }: { label: string; cards?: number }) {
  return (
    <div role="status" aria-live="polite" className="pifi-fade-in flex min-w-0 flex-col gap-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: cards }, (_, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
          key={i}
          aria-hidden
          className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-surface p-3"
          style={{ opacity: 1 - i / (cards + 1) }}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-2.5 py-0.5">
            <span className={cn(BONE, "h-3")} style={{ width: WIDTHS[(i + 1) % WIDTHS.length] }} />
            <span
              className={cn(BONE, "h-2.5 opacity-60")}
              style={{ width: WIDTHS[(i + 4) % WIDTHS.length] }}
            />
          </span>
          <span className={cn(BONE, "size-9 shrink-0")} />
        </div>
      ))}
    </div>
  );
}

/** A conversation that is loading, drawn as a prompt and the lines of a reply. */
export function TranscriptLoading({ label }: { label: string }) {
  const line = (w: string, key: number) => (
    <span key={key} className={cn(BONE, "h-3")} style={{ width: w }} />
  );
  return (
    <div
      role="status"
      aria-live="polite"
      className="pifi-fade-in mx-auto flex w-full max-w-[80ch] min-w-0 flex-col gap-6 py-2"
    >
      <span className="sr-only">{label}</span>
      {[0, 1].map((turn) => (
        <div
          key={turn}
          aria-hidden
          className="flex flex-col gap-3"
          style={{ opacity: 1 - turn / 3 }}
        >
          <span className="h-10 w-[70%] self-end rounded-2xl bg-surface motion-safe:animate-pulse" />
          {["92%", "84%", "96%", "58%"].map(line)}
        </div>
      ))}
    </div>
  );
}

/** 2. Empty state with a next action. */
export function EmptyState({
  title,
  description,
  action,
  secondaryAction,
  icon,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: StateAction;
  secondaryAction?: StateAction;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <Panel
      icon={icon ?? <Inbox className="size-8" />}
      title={title}
      className={className}
      actions={
        (action || secondaryAction) && (
          <>
            {action && <ActionButton action={action} />}
            {secondaryAction && <ActionButton action={secondaryAction} primary={false} />}
          </>
        )
      }
    >
      {description}
    </Panel>
  );
}

const RECONNECT_GRACE_MS = 1500;

/** 3. Floating, zero-layout-shift reconnecting pill. Debounces brief blips; renders nothing while live. */
export function ReconnectingBanner({
  state,
  lastSyncedAt,
  onRetry,
  className,
}: {
  state: ConnectionState;
  lastSyncedAt: string | null;
  onRetry?: () => void;
  className?: string;
}) {
  const disconnected = state !== "live" && !(state === "connecting" && !lastSyncedAt);
  const offline = state === "offline";
  const [visible, setVisible] = useState(offline);

  useEffect(() => {
    if (!disconnected) {
      setVisible(false);
      return;
    }
    if (offline) {
      setVisible(true);
      return;
    }
    const timer = setTimeout(() => setVisible(true), RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [disconnected, offline]);

  if (!disconnected || !visible) return null;
  const when = lastSyncedAt ? formatTime(lastSyncedAt) : "an earlier session";
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+0.5rem)] z-50 flex justify-center px-3 phone:top-[calc(var(--safe-top)+var(--pifi-nav-height)+0.5rem)]",
        className,
      )}
    >
      <div
        role="status"
        aria-live="polite"
        title={`Showing last known data from ${when}`}
        className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-border/90 bg-surface/95 px-3 py-1.5 text-xs text-text shadow-pop backdrop-blur-md"
      >
        {offline ? (
          <ServerOff aria-hidden className="size-3.5 shrink-0 text-warning" />
        ) : (
          <Spinner className="size-3.5 text-warning" />
        )}
        <span className="min-w-0 truncate font-medium">
          {offline ? "Offline" : "Reconnecting…"}
        </span>
        {lastSyncedAt && (
          <span className="hidden text-muted sm:inline">
            · <time dateTime={lastSyncedAt}>{when}</time>
          </span>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 rounded-full px-1.5 py-0.5 font-medium text-accent transition-colors hover:bg-surface-2"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

/** The text of a last-known-data note: "Showing last known {subject} from {time}." */
export function lastKnownText(subject: string, at: string | null | undefined): string {
  return `Showing last known ${subject}${at ? ` from ${formatTime(at)}` : ""}.`;
}

/**
 * Quiet page-level note while the live link is down (the banner above the page
 * carries the state). Hidden while live, and while connecting with nothing synced yet.
 */
export function LastKnownNote({
  subject = "data",
  consequence = "Changes made elsewhere appear after reconnecting.",
  show = true,
  className,
}: {
  /** What is shown, e.g. "automations". */
  subject?: string;
  consequence?: ReactNode;
  /** Extra gate, e.g. only once the data has loaded. */
  show?: boolean;
  className?: string;
}) {
  const state = useConnectionState();
  const staleSince = useStaleSince();
  if (!show || state === "live" || (state === "connecting" && !staleSince)) return null;
  return (
    <p role="status" className={cn("flex items-start gap-1.5 text-sm text-muted", className)}>
      <History aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {lastKnownText(subject, staleSince)} {consequence}
      </span>
    </p>
  );
}

/** 4. Host unavailable (unreachable or reconnecting). Never claims completion. */
export function HostUnavailable({
  hostName,
  connectivity = "unreachable",
  lastSeenAt,
  detail,
  compact,
  className,
}: {
  hostName: string;
  connectivity?: "reconnecting" | "unreachable";
  lastSeenAt?: string | null;
  detail?: ReactNode;
  /** Inline banner instead of a full panel. */
  compact?: boolean;
  className?: string;
}) {
  const title =
    connectivity === "reconnecting"
      ? `Host ${hostName} is reconnecting`
      : `Host ${hostName} is unreachable`;
  const body = (
    <>
      {lastSeenAt ? `Last seen ${formatRelative(lastSeenAt)}. ` : ""}
      {detail ?? "Work on this host keeps its last known state; nothing is restarted elsewhere."}
    </>
  );
  if (compact) {
    return (
      <div
        role="status"
        className={cn(
          "flex items-start gap-2 rounded-md border border-border bg-danger-soft px-3 py-2 text-sm",
          className,
        )}
      >
        <ServerOff aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
        <div className="min-w-0">
          <div className="font-medium">{title}</div>
          <div className="text-muted">{body}</div>
        </div>
      </div>
    );
  }
  return (
    <Panel
      role="status"
      icon={<ServerOff className="size-8" />}
      title={title}
      className={className}
    >
      {body}
    </Panel>
  );
}

/** 5. Permission/interaction pending: a strip linking to the first unanswered item. */
export function InteractionPending({
  count,
  to,
  onOpen,
  label,
  className,
}: {
  count: number;
  to?: string;
  onOpen?: () => void;
  label?: string;
  className?: string;
}) {
  if (count <= 0) return null;
  const text = label ?? (count === 1 ? "Needs input" : `${count} questions need input`);
  const inner = (
    <>
      <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 truncate font-medium">{text}</span>
      <span className="shrink-0 text-accent">Answer</span>
    </>
  );
  const cls = cn(
    "tap flex w-full items-center gap-2 border border-border bg-warning-soft px-3 py-2 text-left text-sm rounded-md",
    className,
  );
  if (to)
    return (
      <Link to={to} className={cls} role="status">
        {inner}
      </Link>
    );
  return (
    <button type="button" onClick={onOpen} className={cls}>
      {inner}
    </button>
  );
}

/** 6. Unsupported capability: says exactly what is not available and what to do instead. */
export function UnsupportedCapability({
  capability,
  reason,
  fallback,
  className,
  flat,
}: {
  capability: string;
  reason: ReactNode;
  fallback?: ReactNode;
  className?: string;
  /** Inside a card already: no box of its own. */
  flat?: boolean;
}) {
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2 text-sm",
        !flat && "rounded-xl border border-border bg-surface px-3 py-2",
        className,
      )}
    >
      <Puzzle aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
      <div className="min-w-0">
        <div className="font-medium">{capability} is not available here</div>
        <div className="text-muted">{reason}</div>
        {fallback && <div className="mt-1">{fallback}</div>}
      </div>
    </div>
  );
}

/** 7. Recoverable error with retry. */
export function ErrorState({
  title = "Something went wrong",
  error,
  onRetry,
  compact,
  className,
}: {
  title?: string;
  error: unknown;
  onRetry?: () => void;
  compact?: boolean;
  className?: string;
}) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (compact) {
    return (
      <div
        role="alert"
        className={cn(
          "flex items-start gap-2 rounded-md border border-border bg-danger-soft px-3 py-2 text-sm",
          className,
        )}
      >
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">{title}</div>
          {message && <div className="break-words text-muted">{message}</div>}
        </div>
        {onRetry && (
          <Button size="sm" onClick={onRetry} icon={<RefreshCw className="size-3.5" />}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  return (
    <Panel
      role="alert"
      icon={<TriangleAlert className="size-8 text-danger" />}
      title={title}
      className={className}
      actions={
        onRetry && (
          <Button variant="primary" onClick={onRetry} icon={<RefreshCw className="size-4" />}>
            Retry
          </Button>
        )
      }
    >
      <span className="break-words">{message}</span>
    </Panel>
  );
}

/** 8. Irrecoverable error with a diagnostics link. */
export function FatalError({
  title = "PiFi cannot show this view",
  error,
  diagnosticsHref = "/settings/diagnostics",
  className,
}: {
  title?: string;
  error: unknown;
  diagnosticsHref?: string;
  className?: string;
}) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    <Panel
      role="alert"
      icon={<CircleAlert className="size-8 text-danger" />}
      title={title}
      className={className}
      actions={
        <>
          <a href={diagnosticsHref} className={buttonClasses("primary")}>
            Open diagnostics
          </a>
          <Button onClick={() => location.reload()}>Reload</Button>
        </>
      }
    >
      <span className="break-words">{message}</span>
    </Panel>
  );
}

/** Inline error message for a failed mutation. */
export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-md border border-border bg-danger-soft px-3 py-2 text-sm"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
      <span className="min-w-0 break-words">{errorMessage(error)}</span>
    </p>
  );
}

/** Shown when this web app and the backend disagree on the API level (the two deploy apart). */
export function ApiMismatchBanner({ mismatch }: { mismatch: ApiMismatch }) {
  if (!mismatch) return null;
  return (
    <div
      role="status"
      className="border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-xs text-text"
    >
      {mismatch === "web_too_old" ? (
        <>
          This web app is older than the backend supports, so some actions may fail.{" "}
          <button
            type="button"
            className="font-medium underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </>
      ) : (
        "The backend is older than this web app, so some actions may fail."
      )}
    </div>
  );
}
