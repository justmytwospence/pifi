// What leaves Pi Roam: the status of each visible session, the requests waiting on the owner, nothing else.
import assert from "node:assert/strict";
import { it } from "node:test";
import { cleanTitle, MAX_ROWS, project, READ_AT, type RequestIn, type SessionRowIn, statusOf } from "../project.ts";

const row = (id: string, over: Partial<SessionRowIn> = {}): SessionRowIn => ({
	row: id,
	name: `Session ${id}`,
	touchedAt: 1000,
	attention: "none",
	summary: { run: "idle", busy: 0, answeredAt: 0, main: "1", reason: "secret failure detail" },
	marks: {},
	...over,
});
const req = (request: string, session: string | undefined, over: Partial<RequestIn> = {}): RequestIn => ({
	request,
	canAnswer: true,
	outcome: null,
	conversation: session === undefined ? undefined : { session },
	...over,
});
const meta = { sourceId: "roam", label: "Pi Roam", rowsPartial: false, requestsPartial: false };

it("maps the sessions plugin's status, with stopped told apart", () => {
	assert.equal(statusOf(row("a", { attention: "failed" })), "failed");
	assert.equal(statusOf(row("a", { attention: "working" })), "working");
	assert.equal(statusOf(row("a", { summary: { run: "stopped" } })), "stopped");
	assert.equal(statusOf(row("a", { summary: { run: "idle", answeredAt: 50 }, marks: { [READ_AT]: 10 } })), "unread");
	// No read mark stored is never unread (the sessions plugin's rule).
	assert.equal(statusOf(row("a", { summary: { run: "idle", answeredAt: 50 } })), "idle");
});

it("counts each open request once, only on a visible session; busy is never waiting", () => {
	const snap = project(
		[row("s1", { attention: "working" }), row("s2")],
		[
			req("r1", "s1"),
			req("r1", "s1"),
			req("r2", "s1"),
			req("r3", "elsewhere"),
			req("r4", undefined),
			req("r5", "s2", { canAnswer: false }),
			req("r6", "s2", { outcome: { kind: "answered" } }),
		],
		5,
		meta,
	);
	const by = Object.fromEntries(snap.rows.map((r) => [r.id, r]));
	assert.equal(by.s1?.waiting, 2);
	assert.equal(by.s2?.waiting, 0);
	assert.equal(by.s1?.status, "working");
});

it("shares nothing but ids, titles, status, times and counts", () => {
	const snap = project([row("s1", { name: "Fix\u0007 the\nlogin" })], [req("r1", "s1")], 7, meta);
	assert.deepEqual(Object.keys(snap.rows[0]!).sort(), ["id", "status", "title", "touchedAt", "waiting"]);
	assert.equal(snap.rows[0]!.title, "Fix the login");
	assert.equal(JSON.stringify(snap).includes("secret failure detail"), false);
	assert.equal(cleanTitle("   "), "Untitled session");
	assert.equal(cleanTitle("x".repeat(400)).length, 160);
});

it("orders waiting, then failures, then the newest, and says when it is cut", () => {
	const rows = Array.from({ length: MAX_ROWS + 5 }, (_, i) => row(`s${i}`, { touchedAt: i }));
	rows.push(row("failed", { attention: "failed", touchedAt: 0 }));
	const snap = project(rows, [req("r", "s3")], 1, meta);
	assert.equal(snap.rows.length, MAX_ROWS);
	assert.equal(snap.partial, true);
	assert.equal(snap.rows[0]!.id, "s3");
	assert.equal(snap.rows[1]!.id, "failed");
	assert.equal(snap.rows[2]!.touchedAt, MAX_ROWS + 4);
});

it("an incomplete request scan gives unknown, never zero", () => {
	const snap = project([row("s1"), row("s2")], [req("r1", "s1")], 1, { ...meta, requestsPartial: true });
	const by = Object.fromEntries(snap.rows.map((r) => [r.id, r]));
	assert.equal(by.s1?.waiting, 1);
	assert.equal(by.s2?.waiting, null);
	assert.equal(snap.partial, true);
});
