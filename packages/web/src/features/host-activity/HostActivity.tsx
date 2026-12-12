import {
  HOST_ACTIVITY_TTL_MS,
  type HostActivityResult,
  type HostActivityRow,
  type HostActivityV1,
} from "@pifi/protocol";
import { useEffect, useState } from "react";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { ApiClientError, apiGet } from "../../sync/api";
import { useSyncStore } from "../../sync/store";

export async function activityOwnerKey(sessionId: string): Promise<string | undefined> {
  try {
    const bytes = new TextEncoder().encode(`pi-activity-v1\0${sessionId}`);
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

function age(time: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Embedded in a tracker surface as well as the standalone dialog. */
export function HostActivityContent(props: { hostId: string; nativeSessionId?: string }) {
  return (
    <HostActivityReader key={JSON.stringify([props.hostId, props.nativeSessionId])} {...props} />
  );
}

function HostActivityReader({
  hostId,
  nativeSessionId,
}: {
  hostId: string;
  nativeSessionId?: string;
}) {
  const host = useSyncStore((s) => s.hosts[hostId]);
  const connected = !!host && !host.revokedAt && host.connectivity === "connected";
  const [sample, setSample] = useState<{
    view: HostActivityV1;
    ageMs: number;
    receivedAt: number;
  }>();
  const [message, setMessage] = useState("Loading host activity…");
  const [selected, setSelected] = useState<string>();
  const [ownerKey, setOwnerKey] = useState<string>();

  useEffect(() => {
    let active = true;
    setOwnerKey(undefined);
    if (nativeSessionId)
      void activityOwnerKey(nativeSessionId).then((key) => {
        if (active) setOwnerKey(key);
      });
    return () => {
      active = false;
    };
  }, [nativeSessionId]);

  useEffect(() => {
    let active = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let generation = 0;
    setSample(undefined);
    setSelected(undefined);
    setMessage(connected ? "Loading host activity…" : "Host activity unavailable");
    if (!connected) return;
    const cancel = () => {
      generation++;
      if (timer) clearTimeout(timer);
      timer = undefined;
      controller?.abort();
      controller = undefined;
    };
    const fetchView = async () => {
      if (!active || stopped || document.hidden || controller) return;
      const current = ++generation;
      const request = new AbortController();
      controller = request;
      const startedAt = performance.now();
      try {
        const result = await apiGet<HostActivityResult>(
          `/api/hosts/${encodeURIComponent(hostId)}/activity`,
          undefined,
          request.signal,
        );
        if (!active || current !== generation) return;
        const receivedAt = performance.now();
        const ageMs =
          result.state === "available"
            ? Math.min(HOST_ACTIVITY_TTL_MS, result.ageMs + Math.ceil(receivedAt - startedAt))
            : HOST_ACTIVITY_TTL_MS;
        if (result.state === "available" && ageMs < HOST_ACTIVITY_TTL_MS) {
          setSample({ view: result.view, ageMs, receivedAt });
          setMessage("");
        } else {
          setSample(undefined);
          setSelected(undefined);
          setMessage("No recent host data");
        }
      } catch (error) {
        if (!active || current !== generation) return;
        setSample(undefined);
        setSelected(undefined);
        setMessage("Host activity unavailable");
        if (
          error instanceof ApiClientError &&
          (error.status === 401 || error.status === 403 || error.status === 404)
        )
          stopped = true;
      } finally {
        if (current === generation) {
          controller = undefined;
          if (active && !stopped && !document.hidden)
            timer = setTimeout(() => void fetchView(), 5000);
        }
      }
    };
    const visibility = () => {
      cancel();
      if (document.hidden) {
        setSample(undefined);
        setSelected(undefined);
        setMessage("No recent host data");
      } else void fetchView();
    };
    document.addEventListener("visibilitychange", visibility);
    void fetchView();
    return () => {
      active = false;
      cancel();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [hostId, connected]);

  useEffect(() => {
    if (!sample) return;
    const remaining = Math.max(
      0,
      HOST_ACTIVITY_TTL_MS - sample.ageMs - (performance.now() - sample.receivedAt),
    );
    const expiry = setTimeout(() => {
      setSample(undefined);
      setSelected(undefined);
      setMessage("No recent host data");
    }, remaining);
    return () => clearTimeout(expiry);
  }, [sample]);

  if (!connected) return <p>Host activity unavailable</p>;
  if (!sample) return <p role="status">{message}</p>;
  const { view } = sample;
  const now = view.sampledAt + sample.ageMs + Math.max(0, performance.now() - sample.receivedAt);
  const groups: [string, HostActivityRow[]][] = [
    ["Running", view.jobs.filter((row) => row.state !== "queued")],
    ["Queued", view.jobs.filter((row) => row.state === "queued")],
  ];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        CPU {view.busyPercent === undefined ? "unknown" : `${Math.round(view.busyPercent)}%`}
        {view.cpuCount !== undefined && ` of ${view.cpuCount}`} · memory {view.memory} · updated{" "}
        {age(view.sampledAt, now)} ago
      </p>
      {view.partial && <p>Partial coverage</p>}
      {(view.piCores !== undefined || view.otherCores !== undefined) && (
        <p>
          Pi sessions {view.piCores?.toFixed(1) ?? "unknown"} cores · Other / unattributed{" "}
          {view.otherCores?.toFixed(1) ?? "unknown"} cores
        </p>
      )}
      {!view.jobs.length && <p>No active jobs reported</p>}
      {groups.map(
        ([title, rows]) =>
          rows.length > 0 && (
            <section key={title} aria-label={title} className="flex flex-col gap-2">
              <h3 className="font-semibold">{title}</h3>
              {rows.map((row) => (
                <div key={row.id} className="rounded border border-border p-2">
                  <button
                    type="button"
                    className="w-full text-left"
                    aria-expanded={selected === row.id}
                    onClick={() => setSelected(selected === row.id ? undefined : row.id)}
                  >
                    <span className="font-medium">
                      {row.project} · {row.label}
                    </span>
                    {ownerKey && row.ownerKey === ownerKey && " · This session"} · {row.state}
                    {row.cores !== undefined && ` · ${row.cores.toFixed(1)} cores`}
                    {row.fraction !== undefined && ` · ${Math.round(row.fraction * 100)}%`}
                    {row.ahead !== undefined && ` · ${row.ahead} ahead`}
                    {row.earlier !== undefined && ` · ${row.earlier} earlier`}
                  </button>
                  {selected === row.id && (
                    <div className="mt-2 flex flex-col gap-1 text-muted">
                      <p>
                        Request: {row.load}
                        {row.workers !== undefined && ` · ${row.workers} workers`}
                      </p>
                      {row.reason && <p>Reason: {row.reason}</p>}
                      <p>
                        Submitted: {new Date(row.submittedAt).toLocaleString()} ·{" "}
                        {row.startedAt
                          ? `Running ${age(row.startedAt, now)}`
                          : `Waiting ${age(row.submittedAt, now)}`}
                      </p>
                      {row.progressAt !== undefined && (
                        <p>Progress updated {age(row.progressAt, now)} ago</p>
                      )}
                      {row.etaAt !== undefined && row.etaAt > now && (
                        <p>Estimated remaining {age(now, row.etaAt)}</p>
                      )}
                      <p>CPU sample age: {age(view.sampledAt, now)}</p>
                    </div>
                  )}
                </div>
              ))}
            </section>
          ),
      )}
    </div>
  );
}

export function HostActivity({
  hostId,
  nativeSessionId,
  open,
  onClose,
}: {
  hostId: string;
  nativeSessionId?: string;
  open: boolean;
  onClose: () => void;
}) {
  const mobile = useBreakpoint() === "mobile";
  const Overlay = mobile ? Sheet : Dialog;
  return (
    <Overlay open={open} onClose={onClose} title="Host queue">
      {open && (
        <HostActivityContent key={hostId} hostId={hostId} nativeSessionId={nativeSessionId} />
      )}
    </Overlay>
  );
}

export function HostActivityButton({
  hostId,
  nativeSessionId,
}: {
  hostId: string;
  nativeSessionId?: string;
}) {
  return (
    <HostActivityButtonInner
      key={JSON.stringify([hostId, nativeSessionId])}
      hostId={hostId}
      nativeSessionId={nativeSessionId}
    />
  );
}

function HostActivityButtonInner({
  hostId,
  nativeSessionId,
}: {
  hostId: string;
  nativeSessionId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="text-accent hover:underline" onClick={() => setOpen(true)}>
        Host queue
      </button>
      <HostActivity
        hostId={hostId}
        nativeSessionId={nativeSessionId}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
