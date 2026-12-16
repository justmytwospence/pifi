import {
  OPEN_MAX_SESSIONS,
  type OpenConfirmInput,
  type OpenDestination,
  type OpenEntry,
  type OpenPreview,
  type OpenResult,
  type OpenTarget,
} from "@pifi/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { create } from "zustand";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { InlineError, LoadingState } from "../../components/ui/states";
import { apiGet, apiPost, errorMessage } from "../../sync/api";

/**
 * Open in…: show existing live terminal sessions once in a chosen client. Core picks the sessions
 * and owns the preview and the receipt; the client decides where they go. Nothing is sent to a
 * client until the preview is confirmed, and the mirror's binding never changes.
 */

interface OpenRequest {
  target: OpenTarget;
  label: string;
  /** Distinguishes two requests for the same target: each gets a fresh dialog. */
  seq: number;
}

interface OpenInClientState {
  request: OpenRequest | null;
  close: () => void;
}

let seq = 0;
/** The element that asked, to give focus back to when the dialog closes. */
let invoker: HTMLElement | null = null;

export const useOpenInClient = create<OpenInClientState>((set) => ({
  request: null,
  close: () => {
    set({ request: null });
    const el = invoker;
    invoker = null;
    if (el?.isConnected) requestAnimationFrame(() => el.focus({ preventScroll: true }));
  },
}));

/** Open the dialog for `target`; `label` names it (a project, scope, run or session title). */
export function openInClient(target: OpenTarget, label: string): void {
  invoker = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
  seq += 1;
  useOpenInClient.setState({ request: { target, label, seq } });
}

const QUOTE = "Couldn’t confirm what opened. Refresh preview before trying again.";
const POLL_MS = 1000;

type Load<T> =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; value: T };

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

export function OpenInClientDialog() {
  const request = useOpenInClient((s) => s.request);
  const close = useOpenInClient((s) => s.close);
  const mobile = useBreakpoint() === "mobile";
  const Surface = mobile ? Sheet : Dialog;
  if (!request) return null;
  return (
    <Surface
      open
      onClose={close}
      title="Open in…"
      description={`Show ${request.label} once in a client.`}
    >
      <OpenInClientBody key={request.seq} request={request} onClose={close} />
    </Surface>
  );
}

function destinationLabel(d: OpenDestination): string {
  return `${d.kind} · ${d.name} · ${d.machine}`;
}

function OpenInClientBody({ request, onClose }: { request: OpenRequest; onClose: () => void }) {
  const [destinations, setDestinations] = useState<Load<OpenDestination[]>>({ status: "loading" });
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<Load<OpenPreview>>({ status: "loading" });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<OpenResult | null>(null);
  const [lost, setLost] = useState(false);
  const submitted = useRef(false);

  // Destinations, once per dialog.
  useEffect(() => {
    const ctl = new AbortController();
    apiGet<OpenDestination[]>("/api/clients/open-destinations", undefined, ctl.signal).then(
      (list) => {
        setDestinations({ status: "ready", value: list });
        const ready = list.filter((d) => d.available);
        if (ready.length === 1) setSelected(ready[0]!.clientId);
      },
      (error) => {
        if (!isAbort(error)) setDestinations({ status: "error", error });
      },
    );
    return () => ctl.abort();
  }, []);

  // The preview of the chosen destination. A newer choice aborts the older request, and a late
  // answer for an older one is ignored.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` re-runs the preview on demand.
  useEffect(() => {
    if (!selected) return;
    const ctl = new AbortController();
    setPreview({ status: "loading" });
    setReceipt(null);
    setLost(false);
    setSubmitError(null);
    submitted.current = false;
    apiPost<OpenPreview>(
      `/api/clients/${encodeURIComponent(selected)}/open-preview`,
      { target: request.target },
      ctl.signal,
    ).then(
      (value) => {
        if (ctl.signal.aborted) return;
        setPreview({ status: "ready", value });
        setChecked(
          new Set(value.entries.filter((e) => e.status === "open").map((e) => e.sessionId)),
        );
      },
      (error) => {
        if (!isAbort(error) && !ctl.signal.aborted) setPreview({ status: "error", error });
      },
    );
    return () => ctl.abort();
  }, [selected, request.target, refresh]);

  // The receipt, once a second until the client has answered or gave up.
  useEffect(() => {
    if (receipt?.state !== "opening" || !selected) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      apiGet<OpenResult>(
        `/api/clients/${encodeURIComponent(selected)}/open/${encodeURIComponent(receipt.requestId)}`,
        undefined,
        ctl.signal,
      ).then(
        (next) => {
          if (!ctl.signal.aborted) setReceipt(next);
        },
        (error) => {
          if (isAbort(error)) return;
          setReceipt({ ...receipt, state: "unknown" });
          setLost(true);
        },
      );
    }, POLL_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [receipt, selected]);

  const refreshPreview = useCallback(() => setRefresh((n) => n + 1), []);

  const confirm = async () => {
    if (!selected || preview.status !== "ready" || submitted.current) return;
    const sessionIds = preview.value.entries
      .filter((e) => e.status === "open" && checked.has(e.sessionId))
      .map((e) => e.sessionId);
    if (sessionIds.length === 0) return;
    submitted.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const body: OpenConfirmInput = { previewId: preview.value.previewId, sessionIds };
    try {
      const result = await apiPost<OpenResult>(
        `/api/clients/${encodeURIComponent(selected)}/open`,
        body,
      );
      setReceipt(result);
    } catch (e) {
      // A lost response is not a failure to send: never resend, refresh first.
      const message = (e as { code?: string }).code === "network" ? QUOTE : errorMessage(e);
      setSubmitError(message);
      setLost(true);
    } finally {
      setSubmitting(false);
    }
  };

  const dests = destinations.status === "ready" ? destinations.value : [];
  const ready = dests.filter((d) => d.available);
  const sorted = useMemo(
    () => [...dests].sort((a, b) => Number(b.available) - Number(a.available)),
    [dests],
  );
  const chosen = dests.find((d) => d.clientId === selected) ?? null;
  const count = checked.size;
  const pendingReceipt = receipt !== null;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="open-in-client">
      {destinations.status === "loading" ? (
        <LoadingState label="Looking for clients…" className="py-4" />
      ) : destinations.status === "error" ? (
        <InlineError error={destinations.error} />
      ) : ready.length === 0 ? (
        <div data-testid="open-no-client" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">No client available</p>
          <p className="text-muted">
            Run a herdr or tmux client that PiFi can reach, then try again.{" "}
            <Link to="/settings/clients" onClick={onClose} className="text-accent underline">
              Settings › Clients
            </Link>
          </p>
          {sorted.length > 0 && <Destinations list={sorted} selected={null} onSelect={() => {}} />}
        </div>
      ) : (
        <Destinations
          list={sorted}
          selected={selected}
          onSelect={(id) => {
            if (id !== selected) setSelected(id);
          }}
          disabled={submitting || pendingReceipt}
        />
      )}

      {chosen && preview.status === "loading" && (
        <LoadingState label="Checking what is open…" className="py-4" />
      )}
      {chosen && preview.status === "error" && (
        <div className="flex flex-col gap-2">
          <InlineError error={preview.error} />
          <div>
            <Button size="sm" onClick={refreshPreview}>
              Refresh preview
            </Button>
          </div>
        </div>
      )}
      {chosen && preview.status === "ready" && !receipt && (
        <PreviewBody
          preview={preview.value}
          destination={chosen}
          checked={checked}
          disabled={submitting}
          onToggle={(id, on) =>
            setChecked((prev) => {
              const next = new Set(prev);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
        />
      )}
      {receipt && <Receipt receipt={receipt} lost={lost} />}
      {submitError && <InlineError error={submitError} />}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        <Button onClick={onClose}>{receipt ? "Done" : "Cancel"}</Button>
        {(submitError ||
          (receipt && (receipt.state === "unknown" || hasProblems(receipt.entries)))) && (
          <Button onClick={refreshPreview}>Refresh preview</Button>
        )}
        {chosen && preview.status === "ready" && !receipt && (
          <Button
            variant="primary"
            busy={submitting}
            disabled={count === 0 || submitting || !!submitError}
            onClick={() => void confirm()}
          >
            {count === 1 ? "Open 1 session" : `Open ${count} sessions`}
          </Button>
        )}
      </div>
    </div>
  );
}

const hasProblems = (entries: OpenEntry[]) =>
  entries.some((e) => e.status === "failed" || e.status === "unconfirmed");

function Destinations({
  list,
  selected,
  onSelect,
  disabled,
}: {
  list: OpenDestination[];
  selected: string | null;
  onSelect: (clientId: string) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1" disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">Open in…</legend>
      {list.map((d) => (
        <label
          key={d.clientId}
          className="tap flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:text-muted"
        >
          <input
            type="radio"
            name="open-destination"
            value={d.clientId}
            checked={selected === d.clientId}
            disabled={!d.available}
            onChange={() => onSelect(d.clientId)}
            className="size-4 shrink-0 accent-[var(--pifi-accent)]"
          />
          <span className="min-w-0 break-words">{destinationLabel(d)}</span>
          {!d.available && <Badge>{d.reason ?? "Unavailable"}</Badge>}
        </label>
      ))}
    </fieldset>
  );
}

const STATUS_NOTE: Partial<Record<OpenEntry["status"], string>> = {
  already: "Already open",
  unavailable: "Unavailable",
};

function groupKey(e: OpenEntry): string {
  return `${e.project ?? "No project"} · ${e.branch ?? "No branch"}`;
}

function PreviewBody({
  preview,
  destination,
  checked,
  disabled,
  onToggle,
}: {
  preview: OpenPreview;
  destination: OpenDestination;
  checked: Set<string>;
  disabled: boolean;
  onToggle: (sessionId: string, on: boolean) => void;
}) {
  const by = (s: OpenEntry["status"]) => preview.entries.filter((e) => e.status === s).length;
  const groups = useMemo(() => {
    const map = new Map<string, OpenEntry[]>();
    for (const e of preview.entries) {
      const key = groupKey(e);
      map.set(key, [...(map.get(key) ?? []), e]);
    }
    return [...map.entries()];
  }, [preview.entries]);
  const layout = preview.layout ?? destination.layout;
  const total = by("open");
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="open-preview">
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="open-counts">
        <li>{`To open ${total}`}</li>
        <li>{`Already open ${by("already")}`}</li>
        <li>{`Unavailable ${by("unavailable")}`}</li>
        <li>{`Not started yet ${preview.notStarted}`}</li>
      </ul>
      {total > OPEN_MAX_SESSIONS && (
        <p className="text-sm text-muted">More than {OPEN_MAX_SESSIONS} live sessions.</p>
      )}
      {layout && <p className="text-sm text-muted">Layout: {layout}</p>}
      {groups.map(([key, entries]) => (
        <section key={key} className="flex min-w-0 flex-col gap-1" aria-label={key}>
          <h3 className="min-w-0 text-xs font-medium break-words text-muted">{key}</h3>
          <ul className="flex min-w-0 flex-col">
            {entries.map((e) => (
              <li key={e.sessionId} className="min-w-0">
                {e.status === "open" ? (
                  <Checkbox
                    label={e.title}
                    checked={checked.has(e.sessionId)}
                    disabled={disabled}
                    onChange={(on) => onToggle(e.sessionId, on)}
                  />
                ) : (
                  <p className="min-w-0 py-1 text-sm break-words text-muted">
                    {e.title} · {STATUS_NOTE[e.status] ?? e.status}
                    {e.reason ? ` (${e.reason})` : ""}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {preview.excluded.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-sm text-muted" data-testid="open-excluded">
          {preview.excluded.map((x) => (
            <li key={x.reason}>{`${x.count} left out: ${x.reason}`}</li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted">Opens once. Your mirror won’t change.</p>
    </div>
  );
}

const RESULT_NOTE: Partial<Record<OpenEntry["status"], string>> = {
  open: "Opening…",
  opened: "Opened",
  already: "Already open",
  failed: "Failed",
  unconfirmed: "Not confirmed",
  unavailable: "Unavailable",
};

function Receipt({ receipt, lost }: { receipt: OpenResult; lost: boolean }) {
  const opened = receipt.entries.filter((e) => e.status === "opened").length;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="open-receipt" role="status">
      <p className="text-sm font-medium">
        {receipt.state === "opening"
          ? "Opening…"
          : receipt.state === "unknown"
            ? lost
              ? QUOTE
              : "Couldn’t confirm everything that opened. Refresh preview before trying again."
            : `Opened ${opened} of ${receipt.entries.length}`}
      </p>
      <ul className="flex min-w-0 flex-col text-sm">
        {receipt.entries.map((e) => (
          <li key={e.sessionId} className="min-w-0 py-0.5 break-words">
            {e.title} · {RESULT_NOTE[e.status] ?? e.status}
            {e.reason ? ` (${e.reason})` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
