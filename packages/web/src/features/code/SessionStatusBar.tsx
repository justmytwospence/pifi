import {
  Bot,
  CirclePause,
  CircleX,
  Eye,
  Hand,
  type LucideIcon,
  Play,
  RotateCw,
  ServerOff,
  Square,
} from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Spinner } from "../../components/ui/Spinner";
import { TextLink } from "../../components/ui/TextLink";
import { cn } from "../../lib/cn";
import { protectionLabel } from "../settings/policyLogic";
import { codeApi } from "./api";
import { type SessionContext, useMutation, useNow } from "./hooks";
import { isBusy, type SessionStatus, type SessionStatusAction, sessionStatus } from "./model";
import type { SessionActions } from "./SessionActions";

const ICON: Record<SessionStatus["kind"], LucideIcon> = {
  subagent: Eye,
  host: ServerOff,
  failed: CircleX,
  interrupted: CirclePause,
  stopped: Square,
  starting: Square,
  compacting: Square,
  automation: Bot,
  human: Hand,
};
const ACTION_ICON: Record<SessionStatusAction, LucideIcon> = {
  resume: RotateCw,
  continue: Play,
  takeover: Hand,
  return: Bot,
};
const TONE = {
  neutral: { row: "border-border-strong text-text", icon: "text-muted" },
  info: { row: "border-info/40 text-text", icon: "text-info" },
  warning: { row: "border-transparent bg-warning-soft text-text", icon: "text-warning" },
  danger: { row: "border-transparent bg-danger-soft text-text", icon: "text-danger" },
} as const;

/** The session's one status line, directly above the composer: one message, one action. */
export function SessionStatusBar({
  ctx,
  actions,
}: {
  ctx: SessionContext;
  actions: SessionActions;
}) {
  const now = useNow(ctx.link === "unreachable", 30_000);
  const status = sessionStatus({
    session: ctx.session,
    hostLink: ctx.link,
    hostName: ctx.hostName,
    hostLastSeenAt: ctx.host?.lastSeenAt,
    control: ctx.control,
    canResume: actions.canResume,
    now,
  });
  const live = !["stopped", "failed", "interrupted"].includes(ctx.session.runtime);
  const policies = live && protectionLabel(ctx.session).startsWith("Not enforced");
  // Reloading Pi reloads the PiFi bridge, which enables protection again.
  const reload = useMutation(() => codeApi.reload(ctx.session.id), {
    success: "Pi reloaded.",
    errorToast: true,
  });
  const canReload =
    ctx.session.bridge?.policyState !== "initializing" &&
    ctx.link === "connected" &&
    !!ctx.session.nativeHandle &&
    ctx.host?.capabilities?.sessionControls === true;
  const stale = live && ctx.session.connectorStale === true;
  const notices = (
    <>
      {policies && (
        <Notice testId="policies-not-enforced">
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>Policies: {protectionLabel(ctx.session)}</span>
            {canReload && (
              <Button
                size="sm"
                variant="secondary"
                className="h-7 shrink-0 rounded-full px-3 text-xs"
                icon={<RotateCw className="size-3.5" />}
                busy={reload.busy}
                disabled={isBusy(ctx.session)}
                title={
                  isBusy(ctx.session) ? "Wait for the run to finish before reloading" : undefined
                }
                onClick={() => void reload.run()}
              >
                Reload
              </Button>
            )}
          </span>
        </Notice>
      )}
      {stale && (
        <Notice testId="connector-stale">
          This Pi started before the latest PiFi update. Quit Pi and resume the session to pick it
          up.
        </Notice>
      )}
    </>
  );
  if (!status) return policies || stale ? <div className="shrink-0 pt-2">{notices}</div> : null;
  const Icon = ICON[status.kind];
  const tone = TONE[status.tone];
  const act = status.action;
  const RUN = {
    resume: actions.resume,
    continue: actions.continueTurn,
    takeover: actions.takeover,
    return: actions.returnToAutomation,
  };
  const BUSY = {
    resume: actions.busy.resume,
    continue: actions.busy.continueTurn,
    takeover: actions.busy.takeover,
    return: actions.busy.ret,
  };
  const run = act && RUN[act.kind];
  const busy = act ? BUSY[act.kind] : false;
  const second = status.secondary;
  const ActIcon = act ? ACTION_ICON[act.kind] : null;
  return (
    <div className="shrink-0 pt-2">
      {notices}
      {/* The conversation ends in this marker: a rule on each side, the state between them. */}
      <div className="mx-auto flex w-full max-w-[80ch] min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-3 flex-1 bg-border" />
        <div
          data-testid="session-status"
          data-kind={status.kind}
          role={status.tone === "danger" ? "alert" : "status"}
          className={cn(
            // A long message takes its own line and its link and buttons wrap below it, so the
            // text never shrinks to a one-letter column on a phone.
            "flex max-w-full min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded-2xl border py-1 pr-1 pl-3 text-xs",
            !(act && run) && "pr-3",
            tone.row,
          )}
        >
          <span className="flex min-w-0 flex-1 items-start gap-2 py-0.5">
            {status.pending ? (
              <Spinner className={cn("size-4 shrink-0", tone.icon)} />
            ) : (
              <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", tone.icon)} />
            )}
            <span className="min-w-0 [overflow-wrap:anywhere]">{status.text}</span>
          </span>
          {status.link && (
            <TextLink to={status.link.to} size="xs" className="shrink-0">
              {status.link.label}
            </TextLink>
          )}
          {second && (
            <button
              type="button"
              disabled={BUSY[second.kind] || busy}
              onClick={RUN[second.kind]}
              className="shrink-0 rounded-full px-2 py-1 font-medium text-muted hover:bg-surface-2 hover:text-text disabled:opacity-55"
            >
              {second.label}
            </button>
          )}
          {act && run && (
            <Button
              size="sm"
              variant={act.kind === "return" ? "secondary" : "primary"}
              className="h-7 shrink-0 rounded-full px-3 text-xs"
              icon={ActIcon ? <ActIcon className="size-3.5" /> : undefined}
              busy={busy}
              onClick={run}
            >
              {act.label}
            </Button>
          )}
        </div>
        <span aria-hidden className="h-px min-w-3 flex-1 bg-border" />
      </div>
    </div>
  );
}

/** A warning line above the status marker. */
function Notice({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p
      role="status"
      data-testid={testId}
      className="mx-auto mb-2 w-full max-w-[80ch] rounded-md border-l-2 border-warning bg-warning-soft px-3 py-1.5 text-sm"
    >
      {children}
    </p>
  );
}
