/**
 * The Sessions home: one ordered projection of the synced sessions into Needs you, Working and
 * Recent, shared by the list, the keyboard order, the native app and (by ID) notification links.
 * Membership, scope, run location, archive and names come from `buildSessionList`.
 */
import { type Interaction, isInputAttentionReason, type Session } from "@pifi/protocol";
import {
  isLiveRuntime,
  isOpenAttention,
  isPendingInteraction,
  isUnacknowledgedAttention,
} from "../../sync/selectors";
import {
  buildSessionList,
  type NavInput,
  type NavOptions,
  type NavRow,
  type NavSection,
  type SessionList,
  type StatusBucket,
} from "./model";

/** Section keys carry the status bucket they stand for (`s:<bucket>`), as status groups do. */
export const HOME_SECTIONS = {
  needs: { key: "s:needs_input", label: "Needs you" },
  working: { key: "s:running", label: "Working" },
  recent: { key: "s:idle", label: "Recent" },
} as const;

type HomeGroup = keyof typeof HOME_SECTIONS;

/** The outstanding item that puts a session under Needs you. */
export interface HomeWait {
  kind: "input" | "failed" | "review";
  /** When the oldest outstanding item appeared. */
  since: string;
  /** The actual question asked, when one is known. */
  question: string | null;
  /** The session's own pending request: the link's `?interaction=`. */
  interactionId: string | null;
  /** Why only the Pi on its machine can answer; null when PiFi can. */
  local: string | null;
}

export interface HomeRow extends NavRow {
  /** The machine the session runs on. */
  host: string;
  wait: HomeWait | null;
}

export interface HomeOptions extends NavOptions {
  /** Sessions another session is waiting on a reply from. */
  awaited?: ReadonlySet<string>;
}

/** The session that answers for `id`: a read-only subagent's waits belong to its owner. */
export function answerSessionId(id: string, sessions: Record<string, Session>): string {
  const seen = new Set<string>();
  let s = sessions[id];
  while (s?.readOnly && s.parentSessionId && sessions[s.parentSessionId] && !seen.has(s.id)) {
    seen.add(s.id);
    s = sessions[s.parentSessionId];
  }
  return s?.id ?? id;
}

/** Where a row opens: the conversation, at its pending request when it has one. */
export function homeHref(row: NavRow & { wait?: HomeWait | null }): string {
  const path = `/code/${encodeURIComponent(row.session.id)}`;
  const request = row.wait?.interactionId;
  return request ? `${path}?interaction=${encodeURIComponent(request)}` : path;
}

interface Facts {
  input?: { since: string };
  failed?: { since: string };
  review?: { since: string };
  own?: Interaction;
  other?: Interaction;
  unsupported?: boolean;
}

const older = (a: string | undefined, b: string) => (a && a <= b ? a : b);

/** What is outstanding per answering session. */
function waitsOf(input: NavInput): Map<string, HomeWait> {
  const facts = new Map<string, Facts>();
  const of = (id: string) => {
    const owner = answerSessionId(id, input.sessions);
    let f = facts.get(owner);
    if (!f) {
      f = {};
      facts.set(owner, f);
    }
    return { owner, f };
  };
  const note = (f: Facts, kind: HomeWait["kind"], at: string) => {
    f[kind] = { since: older(f[kind]?.since, at) };
  };
  for (const i of Object.values(input.interactions)) {
    if (!isPendingInteraction(i)) continue;
    const { owner, f } = of(i.sessionId);
    note(f, "input", i.createdAt);
    const slot = owner === i.sessionId ? "own" : "other";
    if (!f[slot] || i.createdAt < f[slot].createdAt) f[slot] = i;
  }
  for (const a of Object.values(input.attention)) {
    if (!a.sessionId || !isOpenAttention(a)) continue;
    const { f } = of(a.sessionId);
    if (isInputAttentionReason(a.reason) || a.reason === "unsupported_interaction") {
      note(f, "input", a.createdAt);
      if (a.reason === "unsupported_interaction") f.unsupported = true;
    } else if (isUnacknowledgedAttention(a)) {
      if (a.reason === "failed") note(f, "failed", a.createdAt);
      if (a.reason === "ready_for_review") note(f, "review", a.createdAt);
    }
  }
  for (const s of Object.values(input.sessions)) {
    const live = isLiveRuntime(s.runtime);
    const at = s.unreadSince ?? s.lastActivityAt;
    if (s.runtime === "waiting_input" || (live && s.terminalWait)) note(of(s.id).f, "input", at);
    if ((s.runtime === "failed" || (live && s.runError)) && s.unreadSince)
      note(of(s.id).f, "failed", at);
  }
  const out = new Map<string, HomeWait>();
  for (const [id, f] of facts) {
    const kind = f.input ? "input" : f.failed ? "failed" : f.review ? "review" : null;
    if (!kind) continue;
    const request = f.own ?? f.other;
    const session = input.sessions[id];
    const terminal = session && isLiveRuntime(session.runtime) ? session.terminalWait : null;
    let local: string | null = null;
    if (kind === "input") {
      if (request?.source.kind === "unsupported_custom")
        local = request.source.title?.trim() || "an extension's own screen";
      else if (!request && terminal)
        local = terminal.message?.trim() || "Pi is waiting in its terminal";
      else if (!request && f.unsupported) local = "a dialog PiFi cannot show";
    }
    out.set(id, {
      kind,
      since: f[kind]!.since,
      question: request?.title.trim() || null,
      interactionId: f.own?.id ?? null,
      local,
    });
  }
  return out;
}

const KIND_RANK = { input: 0, failed: 1, review: 2 } as const;
const BUCKET: Record<HomeWait["kind"], StatusBucket> = {
  input: "needs_input",
  failed: "failed",
  review: "review",
};

const byActivity = (a: HomeRow, b: HomeRow) =>
  b.session.lastActivityAt.localeCompare(a.session.lastActivityAt) ||
  a.session.id.localeCompare(b.session.id);

const working = (s: Session) => s.runtime === "starting" || s.runtime === "running" || s.compacting;

/**
 * Children under the session that started them, one level in. A child with its own wait stays
 * where its urgency puts it; a quiet child follows its owner; a working one nests only beside a
 * working owner, so live work is never tucked away under Recent.
 */
function arrange(groups: Record<HomeGroup, HomeRow[]>): Record<HomeGroup, HomeRow[]> {
  const where = new Map<string, HomeGroup>();
  for (const g of Object.keys(groups) as HomeGroup[])
    for (const row of groups[g]) where.set(row.session.id, g);
  const under = new Map<string, HomeRow[]>();
  const nested = new Set<string>();
  for (const g of ["working", "recent"] as const) {
    for (const row of groups[g]) {
      const owner = row.startedBy;
      const at = owner && owner !== row.session.id ? where.get(owner) : undefined;
      if (!owner || !at || (g === "working" && at !== "working")) continue;
      under.set(owner, [...(under.get(owner) ?? []), row]);
      nested.add(row.session.id);
    }
  }
  const placed = new Set<string>();
  const out: Record<HomeGroup, HomeRow[]> = { needs: [], working: [], recent: [] };
  const place = (g: HomeGroup, row: HomeRow, depth: 0 | 1) => {
    if (placed.has(row.session.id)) return;
    placed.add(row.session.id);
    out[g].push({ ...row, startedDepth: depth });
    const children = [...(under.get(row.session.id) ?? [])].sort(
      (a, b) =>
        a.session.createdAt.localeCompare(b.session.createdAt) ||
        a.session.id.localeCompare(b.session.id),
    );
    for (const child of children) place(g, child, 1);
  };
  for (const g of Object.keys(groups) as HomeGroup[])
    for (const row of groups[g]) if (!nested.has(row.session.id)) place(g, row, 0);
  // A starting loop has no top; list what is left where it was.
  for (const g of Object.keys(groups) as HomeGroup[]) for (const row of groups[g]) place(g, row, 0);
  return out;
}

/**
 * The home list, one row per session. `filter` "attention" keeps only Needs you; "archived" is a
 * flat search of its own; anything else lists every session that is not archived.
 */
export function buildHome(input: NavInput, opts: HomeOptions): SessionList {
  const archived = opts.filter === "archived";
  const base = buildSessionList(input, {
    ...opts,
    filter: archived ? "archived" : "current",
    groupBy: "none",
    sort: "activity",
    needsInputFirst: false,
    showSubagents: true,
  });
  const waits = archived ? new Map<string, HomeWait>() : waitsOf(input);
  const rows: HomeRow[] = [];
  for (const row of base.rows) {
    const s = row.session;
    const owned = answerSessionId(s.id, input.sessions) !== s.id;
    const wait = owned ? null : (waits.get(s.id) ?? null);
    // A subagent is listed when asked for, when open, or when it waits on you itself.
    if (s.provenance === "subagent" && !opts.showSubagents && !wait && s.id !== opts.keepId)
      continue;
    rows.push({
      ...row,
      attention: wait?.kind === "input",
      bucket: wait ? BUCKET[wait.kind] : working(s) ? "running" : "idle",
      startedBy:
        row.startedBy ?? (s.provenance === "subagent" ? (s.parentSessionId ?? null) : null),
      startedDepth: 0,
      host: input.hosts[s.hostId]?.name ?? "Unknown host",
      wait,
    });
  }
  // buildSessionList nests by starter; the home orders from scratch.
  rows.sort(byActivity);
  if (archived) return { rows, sections: [] };
  const awaited = (r: HomeRow) => Number(!!opts.awaited?.has(r.session.id));
  const groups = arrange({
    needs: rows
      .filter((r) => r.wait)
      .sort(
        (a, b) =>
          KIND_RANK[a.wait!.kind] - KIND_RANK[b.wait!.kind] ||
          awaited(b) - awaited(a) ||
          a.wait!.since.localeCompare(b.wait!.since) ||
          byActivity(a, b),
      ),
    working: rows.filter((r) => !r.wait && r.bucket === "running"),
    recent: rows
      .filter((r) => !r.wait && r.bucket !== "running")
      .sort(
        (a, b) =>
          Number(!!b.session.unreadSince) - Number(!!a.session.unreadSince) || byActivity(a, b),
      ),
  });
  const sections: NavSection[] = (Object.keys(HOME_SECTIONS) as HomeGroup[])
    .filter((g) => opts.filter !== "attention" || g === "needs")
    .map((g) => ({ ...HOME_SECTIONS[g], rows: groups[g] }))
    .filter((section) => section.rows.length > 0);
  return { rows: [], sections };
}
