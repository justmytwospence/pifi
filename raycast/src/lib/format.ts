import type { Connectivity, Host, ProviderUsage, RuntimeState, TaskState } from "./types.ts";

/** Semantic colors; the Raycast layer maps them to Color values. */
export type Tone = "green" | "blue" | "orange" | "red" | "yellow" | "purple" | "secondary";

export const RUNTIME_LABEL: Record<RuntimeState, string> = {
  starting: "Starting",
  idle: "Idle",
  running: "Running",
  waiting_input: "Needs Input",
  interrupted: "Interrupted",
  failed: "Failed",
  stopped: "Stopped",
};

export const RUNTIME_TONE: Record<RuntimeState, Tone> = {
  starting: "blue",
  idle: "green",
  running: "blue",
  waiting_input: "orange",
  interrupted: "yellow",
  failed: "red",
  stopped: "secondary",
};

export const CONNECTIVITY_LABEL: Record<Connectivity, string> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  unreachable: "Unreachable",
};

export const CONNECTIVITY_TONE: Record<Connectivity, Tone> = {
  connected: "green",
  reconnecting: "yellow",
  unreachable: "red",
};

export const TASK_STATE_LABEL: Record<TaskState, string> = {
  backlog: "Backlog",
  ready: "Ready",
  in_progress: "In Progress",
  review: "Review",
  done: "Done",
  canceled: "Canceled",
};

export const PLATFORM_LABEL: Record<Host["platform"], string> = { darwin: "macOS", linux: "Linux" };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "5m ago", "3h ago", "2d ago", then an ISO date. Future times read "in 5m". */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "unknown";
  const diff = now - t;
  const abs = Math.abs(diff);
  if (abs < 45_000) return "now";
  if (abs >= 30 * DAY) return new Date(t).toISOString().slice(0, 10);
  const label =
    abs < HOUR
      ? `${Math.max(1, Math.round(abs / MINUTE))}m`
      : abs < DAY
        ? `${Math.round(abs / HOUR)}h`
        : `${Math.round(abs / DAY)}d`;
  return diff >= 0 ? `${label} ago` : `in ${label}`;
}

/** Cut text at a word boundary and add an ellipsis. */
export function truncate(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The longest-reaching usage window a host reports, for a one-line summary. */
export function usageSummary(usage: ProviderUsage[] | undefined): string | null {
  if (!usage || usage.length === 0) return null;
  const parts: string[] = [];
  for (const u of usage) {
    if (u.status !== "available") {
      parts.push(`${u.provider}: ${u.status}`);
      continue;
    }
    const weekly = u.windows.find((w) => w.id === "weekly") ?? u.windows[0];
    if (weekly) parts.push(`${u.provider} ${Math.round(weekly.usedPct)}% ${weekly.id === "weekly" ? "weekly" : "5h"}`);
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

export function windowLabel(id: "five_hour" | "weekly"): string {
  return id === "five_hour" ? "5-hour" : "Weekly";
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
