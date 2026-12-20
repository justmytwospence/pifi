import type { AutomationActivity, OverseerState, Session, TranscriptItem } from "@pifi/protocol";
import { Compass, PanelRight, SquarePen } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ASK_LABEL } from "../../app/ask";
import { useBreakpoint } from "../../app/useBreakpoint";
import { EntityLinkContext } from "../../components/intent/entityLinks";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Sheet } from "../../components/ui/Overlay";
import { Screen } from "../../components/ui/Screen";
import { Spinner } from "../../components/ui/Spinner";
import { StatusChip, sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { EmptyState } from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { useViewingSession } from "../../presence";
import { apiGet, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { countsLine } from "../automations/items";
import { useWorkspaceDiff } from "../code/Changes";
import { CodeContext } from "../code/context";
import { useSessionContext } from "../code/hooks";
import { useSessionActions } from "../code/SessionActions";
import { Conversation } from "../code/SessionView";
import { getOverseer, newConversation, updateOverseerSettings } from "./api";
import { EntityChip, entityOf, renderEntityLink } from "./EntityChip";

const REFRESH_MS = 30_000;

/**
 * Ask PiFi's state, polled while `enabled` and the tab is visible; with `activity`, automation
 * activity of the last day too (null when the coordinator does not serve it).
 */
export function useOverseerState(enabled = true, opts: { activity?: boolean } = {}) {
  const [state, setState] = useState<OverseerState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [activity, setActivity] = useState<AutomationActivity | null | undefined>(undefined);
  const withActivity = !!opts.activity;
  const reload = useCallback(() => {
    if (withActivity) {
      const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
      apiGet<AutomationActivity>("/api/automations/activity", { since }).then(
        (a) => setActivity(Array.isArray(a?.items) ? a : null),
        () => setActivity(null),
      );
    }
    getOverseer().then(
      (s) => {
        // Until the owner saves settings, the digest's time zone is the coordinator's (UTC in a
        // container): adopt this browser's once, so 07:00 means 07:00 here.
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (s.revision === 0 && tz && s.settings.timezone !== tz) {
          updateOverseerSettings({ timezone: tz, expectedRevision: 0 }).then(setState, () => {});
        }
        setState(s);
        setError(null);
      },
      (e) => setError(e),
    );
  }, [withActivity]);
  useEffect(() => {
    if (!enabled) return;
    reload();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, REFRESH_MS);
    return () => window.clearInterval(t);
  }, [reload, enabled]);
  return { state, error, reload, activity };
}

/** Sessions and tasks the Desk linked to lately, newest first. */
export function inPlay(
  items: TranscriptItem[],
): { kind: "session" | "task"; id: string; label: string }[] {
  const seen = new Map<string, { kind: "session" | "task"; id: string; label: string }>();
  for (const item of items.slice(-20).reverse()) {
    if (item.kind !== "assistant") continue;
    for (const m of item.data.text.matchAll(/\[([^\]]+)\]\((\/(?:code|tasks)\/[^)\s]+)\)/g)) {
      const entity = entityOf(m[2]!);
      if (entity && !seen.has(`${entity.kind}:${entity.id}`))
        seen.set(`${entity.kind}:${entity.id}`, { ...entity, label: m[1]! });
    }
  }
  return [...seen.values()].slice(0, 12);
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-border px-4 py-3">
      <h3 className="mb-2 flex items-center justify-between text-xs font-semibold tracking-wide text-subtle uppercase">
        {title}
        {action}
      </h3>
      {children}
    </section>
  );
}

/** The Desk's side: what it is looking at, what waits on you, when it wakes, and what it costs. */
export function DeskSide({
  state,
  sessionId,
  activity,
}: {
  state: OverseerState;
  sessionId: string | null;
  /** Automation activity of the last day; undefined while loading, null when unavailable. */
  activity?: AutomationActivity | null;
}) {
  const items = useSyncStore((s) => (sessionId ? s.transcripts[sessionId]?.items : undefined));
  const attention = useSyncStore((s) => s.attention);
  const pending = useMemo(
    () => Object.values(attention).filter((a) => a.sessionId === sessionId && !a.resolvedAt),
    [attention, sessionId],
  );
  const hostId = state.settings.hostId ?? state.defaultHostId ?? null;
  const hostName = useSyncStore((s) =>
    hostId ? (s.hosts[hostId]?.name ?? "Unknown host") : "No host",
  );
  const play = useMemo(() => inPlay(items ?? []), [items]);
  const { settings } = state;
  const listening = [
    settings.digestTime ? `Digest ${settings.digestTime}` : null,
    settings.wakeOn.failed ? "Failed runs" : null,
    settings.wakeOn.review ? "Ready for review" : null,
    settings.wakeOn.needsInput ? `Waiting > ${settings.needsInputMinutes}m` : null,
  ].filter((x): x is string => x !== null);
  const edit = (
    <Link
      to="/settings/ask"
      className="text-xs font-medium tracking-normal text-accent normal-case"
    >
      Edit
    </Link>
  );
  return (
    <div className="flex flex-col text-sm" data-testid="desk-side">
      <Section title="In play">
        {play.length === 0 ? (
          <p className="text-muted">Sessions and tasks PiFi mentions here show up, live.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {play.map((e) => (
              <li key={`${e.kind}:${e.id}`}>
                <EntityChip kind={e.kind} id={e.id} label={e.label} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Pending">
        {pending.length === 0 ? (
          <p className="text-muted">Nothing waits on you.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {pending.map((a) => (
              <li key={a.id}>
                <Link
                  to={
                    a.interactionId
                      ? `/ask?interaction=${encodeURIComponent(a.interactionId)}`
                      : "/ask"
                  }
                  className="block rounded-md border border-accent px-2 py-1.5 hover:bg-surface-2"
                >
                  {a.summary}
                  <span className="block text-xs text-subtle">
                    {formatRelative(a.createdAt)} · also in Attention
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Listening" action={edit}>
        <div className="flex flex-wrap gap-1.5">
          {listening.length ? (
            listening.map((l) => (
              <span
                key={l}
                className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs text-muted"
              >
                {l}
              </span>
            ))
          ) : (
            <span className="text-muted">Only when you ask.</span>
          )}
        </div>
      </Section>
      <Section title="Standing instructions" action={edit}>
        <p className="whitespace-pre-wrap text-muted">
          {settings.instructions.trim() || "None yet."}
        </p>
      </Section>
      <Section
        title="Automations"
        action={
          <Link
            to="/automations/activity"
            className="text-xs font-medium tracking-normal text-accent normal-case"
          >
            Activity
          </Link>
        }
      >
        <p className="text-muted" data-testid="desk-automations">
          {activity === undefined
            ? "Loading…"
            : activity === null
              ? "Automation activity is unavailable."
              : countsLine(activity.items) || "Nothing in the last day"}
        </p>
      </Section>
      <Section title="Runs">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted">Host</dt>
          <dd>
            {hostName} · {state.hostOnline ? "online" : "offline"}
          </dd>
          <dt className="text-muted">Today</dt>
          <dd>
            {state.costTodayUsd === null ? "No cost yet" : `$${state.costTodayUsd.toFixed(2)}`} ·{" "}
            {state.wakesToday} {state.wakesToday === 1 ? "wake" : "wakes"}
          </dd>
        </dl>
        {state.chapters.length > 1 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-muted">Earlier conversations</summary>
            <ul className="mt-1 flex flex-col gap-1">
              {state.chapters
                .filter((c) => c.sessionId !== sessionId)
                .reverse()
                .map((c) => (
                  <li key={c.sessionId}>
                    <Link to={`/code/${encodeURIComponent(c.sessionId)}`} className="underline">
                      Started {formatRelative(c.startedAt)}
                    </Link>
                  </li>
                ))}
            </ul>
          </details>
        )}
      </Section>
    </div>
  );
}

function DeskConversation({
  sessionId,
  mobile,
  header,
}: {
  sessionId: string;
  mobile: boolean;
  header: (session: Session | undefined) => React.ReactNode;
}) {
  const session = useSyncStore((s) => s.sessions[sessionId]);
  const ctx = useSessionContext(session);
  const [params] = useSearchParams();
  if (!ctx) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-muted">
        <Spinner /> Starting Ask PiFi…
      </div>
    );
  }
  return (
    <CodeContext.Provider value={{ mobile }}>
      <ConversationPane
        ctx={ctx}
        focusInteractionId={params.get("interaction")}
        header={header(ctx.session)}
      />
    </CodeContext.Provider>
  );
}

function ConversationPane({
  ctx,
  focusInteractionId,
  header,
}: {
  ctx: NonNullable<ReturnType<typeof useSessionContext>>;
  focusInteractionId: string | null;
  header: React.ReactNode;
}) {
  const actions = useSessionActions(ctx);
  const diff = useWorkspaceDiff(ctx, "all", false);
  return (
    <Conversation
      ctx={ctx}
      actions={actions}
      focusInteractionId={focusInteractionId}
      diff={diff}
      header={header}
    />
  );
}

/** The one header of the Ask PiFi page (it replaces the session header). */
export function DeskHeader({
  session,
  unavailable,
  mobile,
  starting,
  onRestart,
  onDetails,
}: {
  session: Session | undefined;
  unavailable: string | null;
  mobile: boolean;
  starting: boolean;
  onRestart: () => void;
  onDetails: () => void;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-bg px-4">
      <Compass aria-hidden className="size-4 shrink-0 text-muted" />
      <span className="shrink-0 font-semibold whitespace-nowrap">{ASK_LABEL}</span>
      {session && <StatusChip kind="custom" status={sessionRuntimeStatus(session)} size="sm" />}
      {!mobile && (
        <span className="truncate text-xs text-muted">across all projects and scopes</span>
      )}
      <span className="flex-1" />
      {unavailable && <span className="truncate text-xs text-warning">{unavailable}</span>}
      {mobile ? (
        // A phone has room for icons only: the title stays on one line.
        <span className="-mr-2 flex shrink-0 items-center">
          <IconButton
            label="New conversation"
            icon={starting ? <Spinner className="size-4" /> : <SquarePen className="size-4" />}
            disabled={starting}
            onClick={onRestart}
          />
          <IconButton
            label="Details"
            icon={<PanelRight className="size-4" />}
            onClick={onDetails}
          />
        </span>
      ) : (
        <Button size="sm" variant="ghost" busy={starting} onClick={onRestart}>
          New conversation
        </Button>
      )}
    </div>
  );
}

/** `/ask`: the overseer's conversation, with what it is looking at beside it. */
export default function DeskView() {
  const bp = useBreakpoint();
  const mobile = bp === "mobile";
  const { state, error, reload, activity } = useOverseerState(true, { activity: true });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const sessionId = state?.sessionId ?? null;
  useViewingSession(sessionId);
  const session = useSyncStore((s) => (sessionId ? s.sessions[sessionId] : undefined));

  const restart = async () => {
    setStarting(true);
    try {
      await newConversation();
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  if (!state) {
    return error ? (
      <EmptyState title={`${ASK_LABEL} is unavailable`} description={errorMessage(error)} />
    ) : (
      <div className="flex h-full items-center justify-center gap-2 text-muted">
        <Spinner /> Loading…
      </div>
    );
  }
  if (!state.settings.enabled) {
    return (
      <EmptyState
        icon={<Compass className="size-8" />}
        title={`${ASK_LABEL} is off`}
        description="Choose a host in Settings › Ask PiFi to turn it on."
        action={{ label: "Open Ask PiFi settings", to: "/settings/ask" }}
      />
    );
  }
  const side = <DeskSide state={state} sessionId={sessionId} activity={activity} />;
  // A phone's header is the screen's own; `<></>` and not null, which would bring the
  // conversation's header back.
  const header = (session: Session | undefined) =>
    mobile ? (
      // biome-ignore lint/complexity/noUselessFragments: not null, which brings the conversation's header back
      <></>
    ) : (
      <DeskHeader
        session={session}
        unavailable={state.unavailableReason}
        mobile={mobile}
        starting={starting}
        onRestart={() => void restart()}
        onDetails={() => setDetailsOpen(true)}
      />
    );
  const body = sessionId ? (
    <DeskConversation sessionId={sessionId} mobile={mobile} header={header} />
  ) : (
    <EmptyState
      icon={<Compass className="size-8" />}
      title="Ask about your work"
      description={
        state.unavailableReason ??
        "Ask PiFi starts when you ask it something, or when there is news."
      }
      action={
        state.unavailableReason
          ? undefined
          : { label: "Start Ask PiFi", onClick: () => void restart() }
      }
    />
  );
  const page = (
    <>
      <div className="flex min-h-0 flex-1">
        <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col")}>
          {!sessionId && header(undefined)}
          <div className="relative min-h-0 flex-1">{body}</div>
        </div>
        {!mobile && (
          <aside className="w-[340px] shrink-0 overflow-y-auto border-l border-border bg-surface">
            {side}
          </aside>
        )}
      </div>
      {mobile && (
        <Sheet open={detailsOpen} onClose={() => setDetailsOpen(false)} title={ASK_LABEL} flush>
          {side}
        </Sheet>
      )}
    </>
  );
  if (mobile) {
    const status = session ? sessionRuntimeStatus(session) : null;
    return (
      <EntityLinkContext.Provider value={renderEntityLink}>
        <Screen
          scroll="content"
          title={ASK_LABEL}
          subtitle={
            status ? (
              <StatusChip kind="custom" status={status} size="sm" />
            ) : (
              state.unavailableReason
            )
          }
          subtitleText={status ? status.label : (state.unavailableReason ?? undefined)}
          actions={[
            {
              id: "new",
              label: "New conversation",
              icon: starting ? <Spinner className="size-5" /> : <SquarePen className="size-5" />,
              symbol: "square.and.pencil",
              disabled: starting,
              onPress: () => void restart(),
            },
            {
              id: "details",
              label: "Details",
              icon: <PanelRight className="size-5" />,
              symbol: "sidebar.right",
              onPress: () => setDetailsOpen(true),
            },
          ]}
        >
          {/* The bottom bar floats over the page: keep the composer above it. */}
          <div className="flex h-full min-w-0 flex-col pb-[var(--shell-bottom,0px)]">{page}</div>
        </Screen>
      </EntityLinkContext.Provider>
    );
  }
  return (
    <EntityLinkContext.Provider value={renderEntityLink}>
      <div className="absolute inset-x-0 top-0 bottom-0 flex min-w-0 flex-col">{page}</div>
    </EntityLinkContext.Provider>
  );
}
