import type { HostResources as Sample } from "@pifi/protocol";
import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { apiGet, isApiError } from "../../sync/api";
import { useSyncStore } from "../../sync/store";

const POLL_MS = 15_000;
/** Older than this, a sample says how the machine was: its age shows and its warnings do not. */
const STALE_MS = 45_000;

const GB = 1024 ** 3;
const gb = (n: number) => (n >= 10 * GB ? `${Math.round(n / GB)}` : (n / GB).toFixed(1));

interface Fact {
  id: string;
  text: string;
  /** What it adds up to, when it is close to a limit. Only a hint: nothing is held back for it. */
  pressure: string | null;
}

/** What a sample says, leaving out what the machine did not report. */
export function resourceFacts(s: Sample, platform: string | undefined): Fact[] {
  const facts: Fact[] = [];
  if (s.cpuPct !== null)
    facts.push({
      id: "cpu",
      text: `CPU ${Math.round(s.cpuPct)}%${s.cores ? ` of ${s.cores} cores` : ""}`,
      pressure: s.cpuPct >= 90 ? "CPU busy" : null,
    });
  if (s.totalMem && s.freeMem !== null) {
    // macOS fills unused memory with file caches and calls only the rest free, so little of it
    // is normal there and warns of nothing. Linux reports what programs can still get.
    const mac = platform === "darwin";
    const used = Math.max(0, s.totalMem - s.freeMem);
    facts.push({
      id: "memory",
      text: `Memory ${gb(used)} of ${gb(s.totalMem)} GB ${mac ? "non-free, with caches" : "used"}`,
      pressure: !mac && s.freeMem / s.totalMem < 0.1 ? "Memory low" : null,
    });
  }
  if (s.totalDisk && s.availableDisk !== null)
    facts.push({
      id: "disk",
      text: `PiFi's disk ${gb(s.availableDisk)} of ${gb(s.totalDisk)} GB available`,
      pressure: s.availableDisk / s.totalDisk < 0.1 ? "Disk low" : null,
    });
  return facts;
}

type State =
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "sample"; sample: Sample; at: number };

/**
 * A host's CPU, memory and disk, measured when somebody looks: asked for every 15 seconds while
 * the page can be seen and the host is connected, and not at all otherwise.
 */
export function HostResources({ hostId, compact }: { hostId: string; compact?: boolean }) {
  const online = useSyncStore((s) => s.hosts[hostId]?.connectivity === "connected");
  const platform = useSyncStore((s) => s.hosts[hostId]?.platform);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setState({ kind: "loading" });
    if (!online) return;
    let ac: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let supported = true;
    const stop = () => {
      clearTimeout(timer);
      ac?.abort();
      ac = null;
    };
    const read = async () => {
      const mine = new AbortController();
      ac = mine;
      try {
        const sample = await apiGet<Sample>(
          `/api/hosts/${encodeURIComponent(hostId)}/resources`,
          undefined,
          mine.signal,
        );
        // Its age counts from here: the host's clock may differ from this one's.
        if (!mine.signal.aborted) setState({ kind: "sample", sample, at: Date.now() });
      } catch (e) {
        if (mine.signal.aborted) return;
        // An older host or coordinator will not learn it while connected; anything else may pass.
        if (isApiError(e, "unsupported_capability") || isApiError(e, "not_found")) {
          supported = false;
          setState({ kind: "none" });
          return;
        }
        setState((s) => (s.kind === "sample" ? s : { kind: "none" }));
      }
      if (mine.signal.aborted) return;
      setNow(Date.now());
      timer = setTimeout(() => void read(), POLL_MS);
    };
    const update = () => {
      stop();
      if (!supported || document.visibilityState === "hidden") return;
      setNow(Date.now());
      void read();
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", update);
    };
  }, [hostId, online]);

  if (!online || state.kind === "none")
    return <span className="text-xs text-muted">Stats unavailable</span>;
  if (state.kind === "loading") return <span className="text-xs text-muted">Reading stats…</span>;
  const stale = now - state.at > STALE_MS;
  const facts = resourceFacts(state.sample, platform);
  if (facts.length === 0) return <span className="text-xs text-muted">Stats unavailable</span>;
  return (
    <span
      data-testid="host-resources"
      className={cn(
        "flex min-w-0 text-xs text-muted tabular-nums",
        compact ? "flex-wrap gap-x-3 gap-y-0.5" : "flex-col gap-0.5 text-sm",
      )}
    >
      {facts.map((f) => (
        <span key={f.id} className={cn(!stale && f.pressure && "font-medium text-warning")}>
          {f.text}
          {!stale && f.pressure && ` · ${f.pressure}`}
        </span>
      ))}
      {(stale || !compact) && (
        <span className="text-subtle">
          {stale ? "As of " : "Measured "}
          {formatRelative(new Date(state.at).toISOString(), Math.max(now, state.at))}
        </span>
      )}
    </span>
  );
}
