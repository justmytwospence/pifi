import type {
  QuotaAccount,
  QuotaForecast,
  QuotaForecastWindow,
  QuotaLinkGroup,
} from "@pifi/protocol";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Meter } from "../../components/ui/PropertyGrid";
import { cn } from "../../lib/cn";
import { formatRelative, formatTime } from "../../lib/time";
import { apiPut, errorMessage, isApiError } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { useQuotas } from "./api";
import { Section } from "./ui";

const MINUTE = 60_000;

/** "2d 4h", "3h 20m", "12m": how far off something is, at the precision that matters. */
export function fmtSpan(ms: number): string {
  const m = Math.max(0, Math.round(ms / MINUTE));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** What the readings say about a limit; only two of these are estimates. */
export function forecastText(w: QuotaForecastWindow, now: number): string {
  switch (w.state) {
    case "limit_reached":
      return "Limit reached";
    case "runs_out":
      return w.exhaustsAt === null
        ? "Runs out before it resets"
        : `At this pace, runs out in ${fmtSpan(w.exhaustsAt - now)}`;
    case "likely_to_last":
      return "Likely to last";
    case "no_recent_burn":
      return "No recent burn";
    case "collecting":
      return "Collecting readings";
    case "reset_unknown":
      return "Reset unknown";
    case "stale":
      return "Stale";
    case "awaiting_reset":
      return "Awaiting reset update";
  }
}

const urgent = (w: QuotaForecastWindow) => w.state === "limit_reached" || w.state === "runs_out";

const same = (a: Account, b: Account) => a.provider === b.provider && a.source === b.source;

/** Hosts whose account of this provider and sign-in is not named, so that you can say it is one. */
export function linkableHosts(q: QuotaForecast, a: QuotaAccount): string[] {
  return [
    ...new Set(
      q.accounts.filter((x) => x.identity !== "verified" && same(x, a)).flatMap((x) => x.hostIds),
    ),
  ].sort();
}

type Account = { provider: string; source: string };

/** The links without these hosts for this account; a group of one is no link. */
export function withoutLink(
  links: QuotaLinkGroup[],
  account: Account,
  hosts: string[],
): QuotaLinkGroup[] {
  return links.flatMap((g) => {
    if (!same(g, account)) return [g];
    const hostIds = g.hostIds.filter((h) => !hosts.includes(h));
    return hostIds.length > 1 ? [{ ...g, hostIds }] : [];
  });
}

/** The links with `hosts` as one account, taken out of any other link they were in. */
export function withLink(
  links: QuotaLinkGroup[],
  { provider, source }: Account,
  hosts: string[],
): QuotaLinkGroup[] {
  return [...withoutLink(links, { provider, source }, hosts), { provider, source, hostIds: hosts }];
}

function WindowRow({ w, now }: { w: QuotaForecastWindow; now: number }) {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 py-1.5">
      <div className="flex min-w-0 items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate">{w.label}</span>
        <span className="shrink-0 tabular-nums">{Math.round(w.usedPct)}% used</span>
      </div>
      <Meter
        percent={w.usedPct}
        tone={w.state === "limit_reached" ? "danger" : urgent(w) ? "warning" : "muted"}
        label={`${w.label} used`}
      />
      <div className="flex min-w-0 flex-wrap gap-x-3 text-xs text-muted tabular-nums">
        <span className={cn(urgent(w) && "font-medium text-warning")}>{forecastText(w, now)}</span>
        {w.ratePerHour !== null && w.ratePerHour > 0 && (
          <span>{w.ratePerHour.toFixed(1)} points an hour</span>
        )}
        {w.resetAt !== null && w.resetAt > now && (
          <span title={formatTime(w.resetAt)}>
            Resets in {fmtSpan(w.resetAt - now)}, {formatTime(w.resetAt)}
          </span>
        )}
        <span className="text-subtle" title={formatTime(w.observedAt)}>
          Read {formatRelative(new Date(w.observedAt).toISOString(), now)}
        </span>
      </div>
    </li>
  );
}

/**
 * Every subscription's limits as status plugins last reported them, and whether each lasts until
 * it resets at the pace of the last day. Apart from the page's range and from what usage costs.
 */
export function QuotaWindows({ className }: { className?: string }) {
  const { data, error, setData, reload } = useQuotas();
  const hosts = useSyncStore((s) => s.hosts);
  /** The account whose hosts are being picked. */
  const [linking, setLinking] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Counted from when the answer came, on the coordinator's clock: this one may differ.
  const [clock, setClock] = useState<{ forecast: QuotaForecast; elapsed: number } | null>(null);
  // Render the new forecast against its own clock even before the effect runs.
  const now = data ? data.generatedAt + (clock?.forecast === data ? clock.elapsed : 0) : 0;
  useEffect(() => {
    if (!data) return;
    const at = Date.now();
    const update = () => setClock({ forecast: data, elapsed: Date.now() - at });
    const t = setInterval(update, MINUTE / 2);
    return () => clearInterval(t);
  }, [data]);

  // An older coordinator has no forecasts.
  if (!data && isApiError(error, "not_found")) return null;
  const hostName = (id: string) => hosts[id]?.name ?? "a host";

  const save = async (groups: QuotaLinkGroup[]) => {
    if (!data) return;
    setBusy(true);
    setProblem(null);
    try {
      setData(
        await apiPut<QuotaForecast>("/api/ledger/quotas/links", {
          revision: data.revision,
          groups,
        }),
      );
      setLinking(null);
    } catch (e) {
      setProblem(errorMessage(e));
      if (isApiError(e, "conflict")) reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Subscription limits"
      hint="now, on every host"
      className={className}
      bodyClassName="px-4 pb-3"
    >
      {!data ? (
        <p className="py-2 text-sm text-muted">
          {error ? `Could not read the limits: ${errorMessage(error)}` : "Reading limits…"}
        </p>
      ) : data.accounts.length === 0 ? (
        <p className="py-2 text-sm text-muted">
          No recent subscription readings. They come from a session whose status plugin reports your
          plan's limits.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col divide-y divide-border">
          {data.accounts.map((a) => {
            const others = a.identity === "verified" ? [] : linkableHosts(data, a);
            return (
              <li key={a.id} data-testid="quota-account" className="min-w-0 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {a.provider}
                      <span className="font-normal text-muted"> · {a.source}</span>
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {a.hostIds.map(hostName).join(", ")}
                      {a.identity === "linked" && " · linked by you"}
                    </span>
                  </span>
                  {a.identity === "linked" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void save(withoutLink(data.links, a, a.hostIds))}
                    >
                      Unlink
                    </Button>
                  )}
                  {others.length > a.hostIds.length && linking !== a.id && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setProblem(null);
                        setPicked(a.hostIds);
                        setLinking(a.id);
                      }}
                    >
                      Link hosts
                    </Button>
                  )}
                </div>
                {linking === a.id && (
                  <fieldset className="mt-1 flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
                    <legend className="px-1 text-xs font-medium">Hosts on one account</legend>
                    <p className="text-xs text-muted">
                      {a.provider} does not say which account a host uses. Pick the hosts signed in
                      to the same one, so their readings count once. Change this when you sign one
                      of them in to another account.
                    </p>
                    {others.map((id) => (
                      <Checkbox
                        key={id}
                        label={hostName(id)}
                        checked={picked.includes(id)}
                        onChange={(on) =>
                          setPicked((p) => (on ? [...p, id].sort() : p.filter((h) => h !== id)))
                        }
                      />
                    ))}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        busy={busy}
                        disabled={picked.length < 2}
                        onClick={() => void save(withLink(data.links, a, picked))}
                      >
                        Save link
                      </Button>
                      <Button size="sm" onClick={() => setLinking(null)}>
                        Cancel
                      </Button>
                    </div>
                  </fieldset>
                )}
                <ul className="min-w-0">
                  {a.windows.map((w) => (
                    <WindowRow key={w.key} w={w} now={now} />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      {problem && (
        <p role="alert" className="py-1 text-xs text-danger">
          {problem}
        </p>
      )}
      {data && data.accounts.length > 0 && (
        <p className="text-xs text-subtle">
          An estimate from the last day's readings, not a promise by the provider.
        </p>
      )}
    </Section>
  );
}

/** Whether a limit is reached or will be before it resets, for the button that opens them. */
export function useQuotaWarning(): boolean {
  const { data } = useQuotas();
  return !!data?.accounts.some((a) => a.windows.some(urgent));
}
