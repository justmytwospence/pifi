// What leaves Pi Roam, worked out from what the owner sees: a pure function, so a test pins it. Only a session's id,
// a one-line title, its status, its last activity and how many open requests wait on it. Never a prompt, a failure's
// detail, a path, a person, a request's content or a transcript.

/** The status PiFi shows, in this priority: failed, working, stopped, unread, idle. */
export type FeedStatus = "working" | "idle" | "failed" | "stopped" | "unread";

export interface FeedRow {
	id: string;
	title: string;
	status: FeedStatus;
	touchedAt: number;
	/** Open requests waiting on the owner; `null` when the requests could not all be read. */
	waiting: number | null;
}

export interface Snapshot {
	v: 1;
	sourceId: string;
	label: string;
	generatedAt: number;
	partial: boolean;
	rows: FeedRow[];
}

/** What a Selection row gives (the fields this reads). */
export interface SessionRowIn {
	row: string;
	name: string;
	touchedAt: number;
	attention: string;
	summary: Record<string, unknown> | null;
	marks: Record<string, unknown>;
}

/** What a request row gives (the fields this reads). */
export interface RequestIn {
	request: string;
	canAnswer: boolean;
	outcome: unknown;
	conversation?: { session: string } | undefined;
}

export const MAX_ROWS = 200;
export const SCAN_MAX = 1000;
const TITLE_MAX = 160;
/** The read mark's name (`pi.sessions.read-at`), as the sessions plugin declares it. */
export const READ_AT = "pi.sessions.read-at";

/** One line, no control characters, at most 160 characters; never empty. */
export function cleanTitle(name: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
	const line = name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
	const cut = line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
	return cut || "Untitled session";
}

/** A row's status (the sessions plugin's `markOf`, with stopped told apart from idle). */
export function statusOf(r: SessionRowIn): FeedStatus {
	if (r.attention === "failed" || r.summary?.run === "failed") return "failed";
	if (r.attention === "working") return "working";
	if (r.summary?.run === "stopped") return "stopped";
	const read = r.marks[READ_AT];
	const answered = r.summary?.answeredAt;
	return typeof read === "number" && typeof answered === "number" && read < answered ? "unread" : "idle";
}

/**
 * The snapshot of `rows` and `requests`. A request counts for a session when it is linked to that session, still
 * open and the owner may answer it, each request once. `rowsPartial`/`requestsPartial`: a scan stopped at its bound,
 * so the snapshot says partial and a session with none found has an unknown count, not zero.
 */
export function project(
	rows: readonly SessionRowIn[],
	requests: readonly RequestIn[],
	now: number,
	meta: { sourceId: string; label: string; rowsPartial: boolean; requestsPartial: boolean },
): Snapshot {
	const ids = new Set(rows.map((r) => r.row));
	const waiting = new Map<string, Set<string>>();
	for (const q of requests) {
		const session = q.conversation?.session;
		if (!session || !ids.has(session) || !q.canAnswer || q.outcome !== null) continue;
		const set = waiting.get(session) ?? new Set<string>();
		set.add(q.request);
		waiting.set(session, set);
	}
	const out: FeedRow[] = rows.map((r) => {
		const n = waiting.get(r.row)?.size ?? 0;
		return {
			id: r.row,
			title: cleanTitle(r.name),
			status: statusOf(r),
			touchedAt: Math.max(0, Math.floor(r.touchedAt)),
			waiting: n > 0 ? Math.min(n, 1000) : meta.requestsPartial ? null : 0,
		};
	});
	const rank = (r: FeedRow) => ((r.waiting ?? 0) > 0 ? 0 : r.status === "failed" ? 1 : 2);
	out.sort((a, b) => rank(a) - rank(b) || b.touchedAt - a.touchedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return {
		v: 1,
		sourceId: meta.sourceId,
		label: meta.label,
		generatedAt: now,
		partial: meta.rowsPartial || meta.requestsPartial || out.length > MAX_ROWS,
		rows: out.slice(0, MAX_ROWS),
	};
}
