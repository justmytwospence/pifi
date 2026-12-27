// The wire shapes of the native bridge (docs/native-bridge.md) and the pure mappers from the web
// app's own models to them. This file is the only place that converts to these shapes; the
// bridge page (BridgePage.tsx) and the screen reporter (components/ui/nativeScreen.ts) use it.

import type { Me as MeResponse } from "../app/auth";
import type { NavLayout } from "../app/navigation";
import { type ScreenRef, screenChain } from "../app/stack/screens";
import type { Tone as BadgeTone } from "../components/ui/Badge";
import type { MenuHeading, MenuItem } from "../components/ui/Menu";
import type { StatusInfo } from "../components/ui/StatusChip";
import {
  type AttentionDisplayGroup,
  type AttentionLook,
  DISPLAY_GROUPS,
  describeAttentionRow,
  type FamilyAttentionItem,
  GROUP_LABEL,
  type Inbox,
} from "../features/attention/logic";
import { isBusy, type NavRow, type StatusBucket } from "../features/code/model";
import { homeHref } from "../features/code/sessionHome";
import {
  BUCKET_STATUS,
  describeSessionRow,
  emptyListTitle,
} from "../features/code/sessionListPresentation";
import type { SessionListModel } from "../features/code/useSessionListModel";
import { feedStatus } from "../features/feeds/FeedRows";
import { type FeedRowView, type FeedSection, feedStatusText } from "../features/feeds/model";

export const BRIDGE_VERSION = 1;

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";
export interface Status {
  label: string;
  tone: Tone;
  glyph: string | null;
  spin: boolean;
}
export interface WireMe {
  deviceId: string;
  deviceName: string;
  admin: boolean;
  origin: string;
}
export interface Dest {
  id: string;
  path: string;
  label: string;
  description: string;
  badge: { count: number; tone: "danger" | "info" } | null;
}
export interface WireNav {
  bar: Dest[];
  more: Dest[];
  /**
   * How much of the Attention badge is other runtimes' sessions (session feeds); only for an app that asked with
   * `includeExternal`, so it can cache the managed count alone.
   */
  externalCount?: number;
}
/** A session another runtime owns (a session feed): read-only, opened at PiFi's own page for it. */
export interface ExternalRow {
  key: string;
  title: string;
  meta: string;
  status: Status;
  path: string;
}
export interface WireRoute {
  tab: string;
  chain: ScreenRef[];
}
export interface SessionRow {
  id: string;
  path: string;
  title: string;
  meta: string;
  projectName: string | null;
  status: Status;
  preview: string | null;
  previewTone: "warning" | "muted";
  time: string;
  pills: { text: string; tone: string | null }[];
  depth: 0 | 1;
  archived: boolean;
  busy: boolean;
  readOnly: boolean;
  canClear: boolean;
}
export interface SessionSection {
  key: string;
  label: string;
  tone: Tone | null;
  /** The group's status when the list is grouped by status, for its heading's pill. */
  status: Status | null;
  rows: SessionRow[];
}
export interface Choice {
  value: string;
  label: string;
}
export interface WireSessionList {
  ready: boolean;
  canStart: boolean;
  startHint: string | null;
  scope: { id: string; name: string } | null;
  scopes: { id: string; name: string }[];
  filter: string;
  filters: { value: string; label: string; count: number | null }[];
  query: string;
  groupBy: string;
  groupings: Choice[];
  sort: string;
  sorts: Choice[];
  needsInputFirst: boolean;
  showSubagents: boolean;
  sections: SessionSection[];
  emptyTitle: string | null;
  /** Other runtimes' sessions under the same filters; only for an app that asked with `includeExternal`. */
  external?: ExternalRow[];
}
export interface AttentionRow {
  key: string;
  kind: "item" | "batch";
  title: string;
  meta: string;
  time: string;
  status: Status;
  sessionPath: string | null;
  detailPath: string;
  canDismiss: boolean;
  canClear: boolean;
}
export interface WireAttention {
  show: string;
  openCount: number;
  dismissedCount: number;
  /** Other runtimes' sessions waiting on you or failed; only with `includeExternal`. */
  external?: ExternalRow[];
  /** How much of `openCount` they are; only with `includeExternal`. */
  externalCount?: number;
  groups: { key: string; label: string; tone: Tone | null; rows: AttentionRow[] }[];
}
export type ChromeMenuItem =
  | {
      id: string;
      label: string;
      danger: boolean;
      disabled: boolean;
      checked: boolean | null;
      hint: string | null;
    }
  | { separator: true }
  | { heading: string };
export interface ChromeAction {
  id: string;
  label: string;
  symbol: string | null;
  badge: boolean | number;
  disabled: boolean;
  menu: ChromeMenuItem[] | null;
}
export interface Chrome {
  title: string;
  subtitle: string | null;
  back: { label: string } | null;
  actions: ChromeAction[];
  primary: Omit<ChromeAction, "id" | "badge"> | null;
  tabBar: "auto" | "hidden";
}

const TONES: readonly string[] = ["neutral", "info", "success", "warning", "danger", "accent"];
const toneOf = (t: string): Tone => (TONES.includes(t) ? (t as Tone) : "neutral");

export function toStatus(s: StatusInfo): Status {
  return { label: s.label, tone: toneOf(s.tone), glyph: s.glyph ?? null, spin: !!s.spin };
}

export function toMe(me: MeResponse): WireMe {
  return {
    deviceId: me.device.id,
    deviceName: me.device.name,
    admin: me.admin,
    origin: me.publicUrl,
  };
}

export function toNav(
  layout: Pick<NavLayout, "bar" | "more">,
  badges: { attention: number; sessions: { count: number; tone: BadgeTone }[] },
): WireNav {
  const dest = (d: (typeof layout.bar)[number]): Dest => {
    let badge: Dest["badge"] = null;
    if (d.badge === "attention" && badges.attention > 0)
      badge = { count: badges.attention, tone: "danger" };
    if (d.badge === "sessions" && badges.sessions[0])
      badge = {
        count: badges.sessions[0].count,
        tone: badges.sessions[0].tone === "danger" ? "danger" : "info",
      };
    return { id: d.id, path: d.to, label: d.label, description: d.description, badge };
  };
  return { bar: layout.bar.map(dest), more: layout.more.map(dest) };
}

const BUCKET_TONE: Record<StatusBucket, Tone | null> = {
  needs_input: "warning",
  failed: "danger",
  review: "success",
  running: "info",
  idle: null,
};

type ListModel = Pick<
  SessionListModel,
  | "list"
  | "groupBy"
  | "prefs"
  | "pending"
  | "waiting"
  | "badges"
  | "scopeName"
  | "whereName"
  | "outsideLabel"
  | "ready"
  | "canStart"
  | "hydrated"
  | "hosts"
  | "projectList"
  | "scope"
  | "scopes"
  | "filterOptions"
>;

export function toSessionList(model: ListModel, now: Date): WireSessionList {
  const row = (r: NavRow): SessionRow => {
    const s = r.session;
    const v = describeSessionRow(r, {
      groupBy: model.groupBy,
      pending: model.pending.get(s.id) ?? null,
      waiting: model.waiting.get(s.id) ?? null,
      badges: model.badges[s.id] ?? [],
      scopeName: model.scopeName,
      outsideLabel: model.outsideLabel,
      now,
    });
    return {
      id: s.id,
      path: homeHref(r),
      title: v.title,
      meta: v.meta,
      projectName: r.project,
      status: toStatus(v.status),
      preview: v.showPreview ? v.preview : null,
      previewTone: v.previewTone,
      time: v.time,
      pills: v.pills.map((p) => ({ text: p.text, tone: p.tone ?? null })),
      depth: r.startedDepth,
      archived: !!s.archivedAt,
      busy: isBusy(s),
      readOnly: !!s.readOnly,
      canClear: r.attention && s.runtime !== "waiting_input",
    };
  };
  const sections: SessionSection[] =
    model.groupBy === "none"
      ? model.list.rows.length > 0
        ? [{ key: "all", label: "", tone: null, status: null, rows: model.list.rows.map(row) }]
        : []
      : model.list.sections.map((sec) => ({
          key: sec.key,
          label: sec.label,
          tone: model.groupBy === "status" ? BUCKET_TONE[sec.key.slice(2) as StatusBucket] : null,
          status:
            model.groupBy === "status"
              ? toStatus(BUCKET_STATUS[sec.key.slice(2) as StatusBucket])
              : null,
          rows: sec.rows.map(row),
        }));
  const empty = sections.every((s) => s.rows.length === 0);
  return {
    ready: model.ready,
    canStart: model.canStart,
    startHint:
      model.hydrated && model.hosts.length === 0
        ? "Connect a host to start sessions"
        : model.hydrated && model.projectList.length === 0
          ? "Connect GitHub to start project sessions"
          : null,
    scope: model.scope ? { id: model.scope.id, name: model.scope.name } : null,
    scopes: Object.values(model.scopes).map((s) => ({ id: s.id, name: s.name })),
    filter: model.prefs.filter,
    filters: model.filterOptions.map((f) => ({ value: f.value, label: f.label, count: f.count })),
    query: model.prefs.query,
    groupBy: model.groupBy,
    // Older shells still show the picker. Never advertise a choice the home ignores.
    groupings: [{ value: model.groupBy, label: model.groupBy === "none" ? "Archive" : "Status" }],
    sort: "activity",
    sorts: [{ value: "activity", label: "Activity" }],
    needsInputFirst: true,
    showSubagents: model.prefs.showSubagents,
    sections,
    emptyTitle: empty
      ? emptyListTitle({
          filter: model.prefs.filter,
          query: model.prefs.query,
          whereName: model.whereName,
          scopeName: model.scopeName,
        })
      : null,
  };
}

const GROUP_TONE: Partial<Record<AttentionDisplayGroup, Tone>> = {
  needs_input: "warning",
  failed: "danger",
  ready_for_review: "success",
  plans: "accent",
};

export function toAttention(
  inbox: Pick<Inbox<FamilyAttentionItem>, "groups">,
  show: string,
  openCount: number,
  dismissedCount: number,
  look: AttentionLook,
): WireAttention {
  const groups = DISPLAY_GROUPS.map((g) => ({
    key: g,
    label: GROUP_LABEL(g),
    tone: GROUP_TONE[g] ?? null,
    rows: (inbox.groups[g] ?? []).map((row): AttentionRow => {
      const v = describeAttentionRow(row, look);
      return {
        key: row.key,
        kind: row.kind,
        title: v.title,
        meta: v.meta,
        time: v.time,
        status: toStatus(v.status),
        sessionPath: v.sessionPath,
        detailPath: `/attention?${row.kind === "batch" ? "batch" : "item"}=${encodeURIComponent(row.key)}`,
        canDismiss: v.canDismiss,
        canClear: v.canClear,
      };
    }),
  })).filter((g) => g.rows.length > 0);
  return { show, openCount, dismissedCount, groups };
}

export function toMenu(items: (MenuItem | MenuHeading | "separator")[]): ChromeMenuItem[] {
  return items.map((i) =>
    i === "separator"
      ? { separator: true as const }
      : "heading" in i
        ? { heading: i.heading }
        : {
            id: i.id,
            label: i.label,
            danger: !!i.danger,
            disabled: !!i.disabled,
            checked: i.kind ? !!i.checked : null,
            hint: i.hint ?? null,
          },
  );
}

/** What a page's top Screen declares, for the app's bars (actions drawn in the page are left out). */
export function toChrome(props: {
  title: unknown;
  titleText?: string;
  subtitleText?: string;
  back?: { label: string; to?: string; onBack?: () => void } | null;
  actions?: {
    id: string;
    label: string;
    symbol?: string;
    badge?: boolean | number;
    disabled?: boolean;
    menu?: (MenuItem | MenuHeading | "separator")[];
    node?: unknown;
  }[];
  primaryAction?: {
    label: string;
    symbol?: string;
    disabled?: boolean;
    menu?: (MenuItem | MenuHeading | "separator")[];
  } | null;
  tabBar?: "auto" | "hidden";
}): Chrome {
  return {
    title: props.titleText ?? (typeof props.title === "string" ? props.title : ""),
    subtitle: props.subtitleText ?? null,
    back:
      props.back && "onBack" in props.back && props.back.onBack
        ? { label: props.back.label }
        : null,
    actions: (props.actions ?? [])
      .filter((a) => !a.node)
      .map((a) => ({
        id: a.id,
        label: a.label,
        symbol: a.symbol ?? null,
        badge: a.badge ?? false,
        disabled: !!a.disabled,
        menu: a.menu ? toMenu(a.menu) : null,
      })),
    primary: props.primaryAction
      ? {
          label: props.primaryAction.label,
          symbol: props.primaryAction.symbol ?? null,
          disabled: !!props.primaryAction.disabled,
          menu: props.primaryAction.menu ? toMenu(props.primaryAction.menu) : null,
        }
      : null,
    tabBar: props.tabBar ?? "auto",
  };
}

/**
 * In the app, whether a navigation stays on this web screen (`allow`), goes back to the screen
 * beneath it (`pop`), or opens another screen the app pushes (`open`).
 */
export function guardDecision(root: ScreenRef[], next: ScreenRef[]): "allow" | "pop" | "open" {
  const last = (c: ScreenRef[]) => c[c.length - 1]?.key;
  if (last(root) === last(next)) return "allow";
  if (root.length > 1 && last(next) === root[root.length - 2]?.key) return "pop";
  return "open";
}

/** A `route` answer: the tab a path belongs to and the screens from that tab's root down to it. */
export interface WireRoute {
  tab: string;
  chain: ScreenRef[];
}

/**
 * Where the app shows `path`: its tab and stack. The last screen keeps the path's query and
 * fragment (a tab root with one is pushed on that root); a page outside every tab's stack opens
 * under More.
 */
export function toRoute(path: string, nav: Pick<NavLayout, "bar">): WireRoute {
  const url = new URL(path, "http://pifi.invalid");
  let chain = screenChain(url.pathname, nav);
  const tabs = new Set<string>([...nav.bar.map((d) => d.id), "more"]);
  if (!tabs.has(chain[0]!.key)) chain = [{ key: "more", path: "/more" }, ...chain];
  const extra = url.search + url.hash;
  if (extra && chain.length > 1) {
    const last = chain[chain.length - 1]!;
    chain = [...chain.slice(0, -1), { ...last, path: last.path + extra }];
  } else if (extra) {
    // A tab root with a query (an Attention item) is pushed on that root.
    const path = url.pathname + extra;
    chain = [...chain, { key: path, path }];
  }
  return { tab: chain[0]!.key, chain };
}

/** A feed row for the app: its status in the app's shape and PiFi's own page for it. */
export function toExternalRows(rows: readonly FeedRowView[]): ExternalRow[] {
  return rows.map((r) => ({
    key: r.key,
    title: r.title,
    meta: `${feedStatusText(r)} · ${r.label} on ${r.hostName}`,
    status: toStatus(feedStatus(r)),
    path: r.path,
  }));
}

/** The session list with other runtimes' sessions: their rows, and the filter counts with them. */
export function withExternalSessions(
  list: WireSessionList,
  sections: readonly FeedSection[],
  counts: Record<string, number>,
): WireSessionList {
  const external = toExternalRows(sections.flatMap((s) => s.rows));
  return {
    ...list,
    filters: list.filters.map((f) => ({
      ...f,
      count: f.count === null ? null : f.count + (counts[f.value] ?? 0),
    })),
    emptyTitle: external.length > 0 ? null : list.emptyTitle,
    external,
  };
}

/** Attention with other runtimes' sessions (Open only), counted once. */
export function withExternalAttention(
  list: WireAttention,
  rows: readonly FeedRowView[],
): WireAttention {
  const external = list.show === "open" ? toExternalRows(rows) : [];
  return {
    ...list,
    openCount: list.openCount + rows.length,
    external,
    externalCount: rows.length,
  };
}

/** The nav with other runtimes' sessions in the Attention badge, and how much of it they are. */
export function withExternalNav(nav: WireNav, count: number): WireNav {
  const add = (d: Dest): Dest =>
    d.id !== "attention" || count === 0
      ? d
      : { ...d, badge: { count: (d.badge?.count ?? 0) + count, tone: "danger" } };
  return { bar: nav.bar.map(add), more: nav.more.map(add), externalCount: count };
}
