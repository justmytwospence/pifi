import type { NoticeCounts } from "@pifi/protocol";
import {
  Bell,
  Compass,
  FolderGit2,
  Hourglass,
  ListChecks,
  type LucideIcon,
  MessagesSquare,
  Settings,
  SquareKanban,
  Timer,
  Workflow,
} from "lucide-react";
import type { Tone } from "../components/ui/Badge";
import { ASK_NAV_LABEL } from "./ask";

export type NavId =
  | "code"
  | "projects"
  | "board"
  | "attention"
  | "ask"
  | "tasks"
  | "queue"
  | "automations"
  | "time"
  | "settings";

export interface Destination {
  id: NavId;
  to: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Path prefixes that make this destination active. */
  match: string[];
  badge?: "attention" | "sessions";
}

export const DESTINATIONS: Record<NavId, Destination> = {
  code: {
    id: "code",
    to: "/code",
    label: "Sessions",
    description: "Pi sessions on every host",
    icon: MessagesSquare,
    match: ["/code"],
    badge: "sessions",
  },
  projects: {
    id: "projects",
    to: "/projects",
    label: "Projects",
    description: "Repositories and worktrees on every host",
    icon: FolderGit2,
    match: ["/projects"],
  },
  board: {
    id: "board",
    to: "/board",
    label: "Board",
    description: "Branches by stage",
    icon: SquareKanban,
    match: ["/board"],
  },
  attention: {
    id: "attention",
    to: "/attention",
    label: "Activity",
    description: "Questions, failures and reviews",
    icon: Bell,
    match: ["/attention"],
    badge: "attention",
  },
  ask: {
    id: "ask",
    to: "/ask",
    label: ASK_NAV_LABEL,
    description: "Ask about all your work and let PiFi coordinate it",
    icon: Compass,
    match: ["/ask"],
  },
  tasks: {
    id: "tasks",
    to: "/tasks",
    label: "Tasks",
    description: "Automation tasks and review",
    icon: ListChecks,
    match: ["/tasks"],
  },
  queue: {
    id: "queue",
    to: "/queue",
    label: "Queue",
    description: "Running and queued runs",
    icon: Timer,
    match: ["/queue"],
  },
  automations: {
    id: "automations",
    to: "/automations",
    label: "Automations",
    description: "Schedules, webhooks and history",
    icon: Workflow,
    match: ["/automations"],
  },
  time: {
    id: "time",
    to: "/time",
    label: "Time",
    description: "Attention, agent time and cost",
    icon: Hourglass,
    match: ["/time"],
  },
  settings: {
    id: "settings",
    to: "/settings",
    label: "Settings",
    description: "Hosts, devices, projects, notifications",
    icon: Settings,
    match: ["/settings"],
  },
};

/** The Sessions badges: sessions waiting on you, then finished ones (only the first when compact). */
export function sessionsBadgeItems(
  c: NoticeCounts,
  compact: boolean,
): { count: number; tone: Tone; label: string }[] {
  const out: { count: number; tone: Tone; label: string }[] = [];
  if (c.waiting > 0) out.push({ count: c.waiting, tone: "danger", label: "waiting on you" });
  if (c.done > 0 && (!compact || c.waiting === 0)) {
    out.push({ count: c.done, tone: "info", label: "finished" });
  }
  return out;
}

export const DEFAULT_NAV_ORDER: NavId[] = [
  "code",
  "projects",
  "board",
  "attention",
  "ask",
  "tasks",
  "queue",
  "automations",
  "time",
  "settings",
];
/** Destinations in the phone's bottom bar by default; the rest are under More. */
export const DEFAULT_NAV_BAR = 4;
/** The bottom bar holds at most this many, beside More. */
export const MAX_NAV_BAR = 4;

/** A stored order made whole: unknown entries dropped, new destinations appended, bar clamped. */
export function normalizeNav(order: unknown, bar: unknown): { order: NavId[]; bar: number } {
  const known = new Set<string>(DEFAULT_NAV_ORDER);
  const seen = new Set<string>();
  const out: NavId[] = [];
  for (const id of Array.isArray(order) ? order : []) {
    if (typeof id === "string" && known.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id as NavId);
    }
  }
  for (const id of DEFAULT_NAV_ORDER) if (!seen.has(id)) out.push(id);
  const n = typeof bar === "number" && Number.isFinite(bar) ? Math.round(bar) : DEFAULT_NAV_BAR;
  return { order: out, bar: Math.min(MAX_NAV_BAR, Math.max(1, n)) };
}

export interface NavLayout {
  /** Every advertised destination. */
  all: Destination[];
  /** The labeled destinations of the phone's bottom bar, before More; the rail shows `all`. */
  bar: Destination[];
  /** Under More. */
  more: Destination[];
}

/** The More page's groups. `/ask` stays addressable but is not advertised. */
export const MORE_GROUPS: { label: string; ids: NavId[] }[] = [
  { label: "Activity & review", ids: ["attention", "board"] },
  { label: "Automation", ids: ["automations", "tasks", "queue"] },
  { label: "Manage", ids: ["time", "settings"] },
];

const BAR: Destination[] = [DESTINATIONS.code, DESTINATIONS.projects];
const MORE: Destination[] = MORE_GROUPS.flatMap((g) => g.ids.map((id) => DESTINATIONS[id]));
const LAYOUT: NavLayout = { all: [...BAR, ...MORE], bar: BAR, more: MORE };

/** The fixed layout: a stored order or bar count from older versions is ignored, not deleted. */
export function navLayout(): NavLayout {
  return LAYOUT;
}

export function useNavLayout(): NavLayout {
  return LAYOUT;
}

export function isActive(d: { match: string[] }, pathname: string): boolean {
  return d.match.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
