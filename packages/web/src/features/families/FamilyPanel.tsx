import type { Session } from "@pifi/protocol";
import { useMemo, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { PaneSection } from "../../components/ui/PropertyGrid";
import { RUNTIME_STATUS, StatusChip, sessionRuntimeStatus } from "../../components/ui/StatusChip";
import { TextArea } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { appendDraft } from "../../drafts";
import { errorMessage } from "../../sync/api";
import { sessionsNeedingAttention } from "../../sync/selectors";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "../code/api";
import { composerBlockReason, hostLink, isBusy, type SendMode, sendModes } from "../code/model";
import { type FamilyChild, familyOf } from "./model";
import { peekLines, replyModes } from "./panelModel";
import { useFamilies } from "./useFamilies";

const sessionHref = (id: string) => `/code/${encodeURIComponent(id)}`;

/**
 * The sessions this one started, with a peek at each one's latest output and a way to answer or
 * interrupt it from here, and the session that started this one. Anything sent goes through the
 * same prompt and stop routes as the child's own composer and header.
 */
export function FamilyPanel({ session }: { session: Session }) {
  const sessions = useSyncStore((s) => s.sessions);
  const attention = useSyncStore((s) => s.attention);
  const interactions = useSyncStore((s) => s.interactions);
  const families = useFamilies();
  const family = useMemo(
    () => familyOf(session, sessions, families),
    [session, sessions, families],
  );
  const needInput = useMemo(
    () => sessionsNeedingAttention(attention, interactions),
    [attention, interactions],
  );
  const startedBy = session.startedBy?.kind === "session";
  const waiting = family.starter
    ? families.waits.some(
        (w) => w.sessionId === session.id && w.subscriberSessionId === family.starter?.id,
      )
    : false;
  return (
    <div data-testid="family-panel" className="flex min-w-0 flex-col [&>section:first-child]:pt-1">
      {startedBy && (
        <PaneSection title="Origin">
          <p className="text-sm">
            {family.starter ? (
              <>
                Started by{" "}
                <TextLink to={sessionHref(family.starter.id)} size="sm">
                  {family.starter.title}
                </TextLink>
              </>
            ) : (
              "Started by another session"
            )}
          </p>
          {waiting && (
            <p className="mt-1 text-xs text-muted">It is waiting for this session&apos;s reply.</p>
          )}
        </PaneSection>
      )}
      {family.children.length > 0 && (
        <PaneSection title="Started sessions">
          <ul className="flex min-w-0 flex-col gap-3">
            {family.children.map((child) => (
              <li key={child.session.id} className="min-w-0">
                <ChildBlock child={child} needsInput={needInput.has(child.session.id)} />
              </li>
            ))}
          </ul>
        </PaneSection>
      )}
    </div>
  );
}

function ChildBlock({ child, needsInput }: { child: FamilyChild; needsInput: boolean }) {
  const { session } = child;
  const host = useSyncStore((s) => s.hosts[session.hostId]);
  const [peekOpen, setPeekOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRuntime = isBusy(session);
  const modes = replyModes(sendModes(session, host?.capabilities));
  const status =
    needsInput || session.runtime === "waiting_input"
      ? RUNTIME_STATUS.waiting_input
      : sessionRuntimeStatus(session);
  const output = session.lastAssistantText?.trim() ? session.lastAssistantText : null;
  const peek = output ? peekLines(output) : null;
  const trimmed = text.trim();
  // The same reasons the session's own composer cannot send (host offline, starting, compacting).
  const blocked = composerBlockReason({
    session,
    hostLink: hostLink(host, session),
    hostName: host?.name ?? "Unknown host",
  });
  const disabled = busy || session.readOnly || !!session.archivedAt || !!blocked;

  const act = async (fn: () => Promise<unknown>, onDone?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const send = (mode: SendMode) =>
    act(
      () =>
        codeApi.prompt(session.id, {
          text: trimmed,
          mode,
          images: [],
          clientMessageId: `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        }),
      () => setText(""),
    );
  // As the session header's Interrupt: queued messages come back to its composer, not lost.
  const interrupt = () =>
    act(async () => {
      let queued: string[] = [];
      try {
        const q = await codeApi.clearQueue(session.id);
        queued = [...q.steering, ...q.followUp].filter((t) => t.trim() !== "");
      } catch {
        // Stopping clears the queue anyway; only the hand-back is lost.
      }
      await codeApi.stop(session.id);
      if (queued.length > 0) appendDraft(session.id, queued.join("\n\n"));
    });

  return (
    <div
      data-testid="family-child"
      data-session-id={session.id}
      className="min-w-0 rounded-md border border-border bg-surface p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StatusChip kind="custom" status={status} size="sm" />
        <TextLink to={sessionHref(session.id)} size="sm" className="truncate">
          {session.title}
        </TextLink>
        {child.awaited.length > 0 && (
          <Badge tone="info" label="This session is waiting for its reply">
            awaited
          </Badge>
        )}
      </div>
      {needsInput && (
        <p className="mt-1 text-xs">
          <TextLink to={sessionHref(session.id)} size="xs">
            Needs your input
          </TextLink>
        </p>
      )}
      <div className="mt-2 min-w-0 text-xs text-muted">
        {peek ? (
          <>
            <p data-testid="child-peek" className="break-words whitespace-pre-wrap">
              {peekOpen ? output : peek.head}
            </p>
            {peek.more && (
              <TextLink size="xs" className="mt-1" onClick={() => setPeekOpen((v) => !v)}>
                {peekOpen ? "Show less" : "Show all"}
              </TextLink>
            )}
          </>
        ) : (
          <p>No output yet</p>
        )}
      </div>
      {modes.send && !session.readOnly && !session.archivedAt && (
        <form
          className="mt-3 flex min-w-0 flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && !disabled && modes.send) void send(modes.send);
          }}
        >
          <TextArea
            aria-label={`Reply to ${session.title}`}
            placeholder="Reply to this session"
            minRows={2}
            maxHeight="12rem"
            value={text}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
          />
          {blocked && (
            <p data-testid="child-reply-blocked" className="text-xs text-muted">
              {blocked.reason}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={!trimmed || disabled}>
              Send
            </Button>
            {modes.queue && (
              <Button
                type="button"
                size="sm"
                disabled={!trimmed || disabled}
                onClick={() => modes.queue && void send(modes.queue)}
              >
                Queue
              </Button>
            )}
            {busyRuntime && (
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => void interrupt()}
              >
                Interrupt
              </Button>
            )}
          </div>
        </form>
      )}
      {!modes.send && busyRuntime && (
        <div className="mt-3">
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => void interrupt()}
          >
            Interrupt
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
