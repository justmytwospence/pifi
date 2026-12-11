// @module-tag slow
import { SessionFamilies } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { startCoordinator, type TestCoordinator } from "./helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const checks = (tail: string) => [
  { command: "pnpm test", exitCode: 1, outputTail: tail },
  { command: "pnpm lint", exitCode: 0, outputTail: "ok" },
];

function snapshot(n: number, lastReply: string, checkResults: unknown) {
  return {
    version: 1,
    outcomeId: `out_${n}`,
    subscriptionId: `sub_${n}`,
    sessionId: `ses_child${n}`,
    projectId: null,
    title: `Child ${n}`,
    trigger: "launch",
    messageId: null,
    outcome: "replied",
    detail: null,
    occurredAt: `2026-01-01T00:00:0${n}.000Z`,
    lastReply,
    lastReplyTruncated: false,
    evidence: {
      branch: null,
      dirty: false,
      changedFiles: 0,
      unmerged: false,
      ahead: 0,
      behind: 0,
      pullRequest: null,
      needsInput: false,
      openPermissionRequestIds: [],
      checks: checkResults,
      gateRounds: 0,
    },
  };
}

function addOutcome(n: number, snap: ReturnType<typeof snapshot>) {
  const db = t!.c.store;
  const at = `2026-01-01T00:00:0${n}.000Z`;
  db.st
    .get(
      `INSERT INTO session_subscriptions (id, session_id, subscriber_kind, subscriber_id,
        trigger_kind, created_at, resolved_at) VALUES (?, ?, 'session', 'ses_parent', 'launch', ?, ?)`,
    )
    .run(`sub_${n}`, snap.sessionId, at, at);
  db.st
    .get(
      `INSERT INTO session_outcomes (id, subscription_id, session_id, outcome, snapshot_json,
        created_at) VALUES (?, ?, ?, 'replied', ?, ?)`,
    )
    .run(`out_${n}`, `sub_${n}`, snap.sessionId, JSON.stringify(snap), at);
}

describe("session families route", () => {
  it("lists replies cut to their start and check output to its end; by id they are whole", async () => {
    t = await startCoordinator();
    const long = `Start. ${"\u00e9 more \ud83d\ude00 ".repeat(200)}`;
    const tail = `${"x".repeat(5000)} the end`;
    addOutcome(1, snapshot(1, "Short reply", null));
    addOutcome(2, snapshot(2, long, checks(tail)));
    addOutcome(3, snapshot(3, "Fine", checks("short output")));
    const list = await t.admin("GET", "/api/session-families");
    expect(list.status).toBe(200);
    // What every web app parses, the previous one too.
    const families = SessionFamilies.parse(list.body);
    const [three, two, one] = families.outcomes;
    // Untouched snapshots come back as stored, without the flag.
    expect(one).toEqual({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot(1, "Short reply", null),
    });
    expect(three).toEqual({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot(3, "Fine", checks("short output")),
    });
    // A long reply keeps its first 300 characters (code points, as the cap counts them).
    expect(two!.replyPreview).toBe(true);
    expect(Array.from(two!.snapshot.lastReply)).toEqual([
      ...Array.from(long).slice(0, 300),
      "\u2026",
    ]);
    // A long check output keeps its end; short ones and every other field are as stored.
    const cut = two!.snapshot.evidence.checks!;
    expect(cut[0]).toEqual({
      command: "pnpm test",
      exitCode: 1,
      outputTail: `\u2026${tail.slice(-300)}`,
    });
    expect(cut[1]).toEqual({ command: "pnpm lint", exitCode: 0, outputTail: "ok" });
    expect({
      ...two!.snapshot,
      lastReply: "",
      evidence: { ...two!.snapshot.evidence, checks: null },
    }).toEqual({ ...snapshot(2, "", null) });
    // A long check output alone marks the entry as shortened.
    addOutcome(4, snapshot(4, "Short", checks(tail)));
    const again = await t.admin("GET", "/api/session-families");
    expect(again.body.outcomes[0]).toMatchObject({
      replyPreview: true,
      snapshot: { lastReply: "Short" },
    });
    // The reply by id is whole.
    const whole = await t.admin("GET", "/api/session-outcomes/out_2");
    expect(whole.body).toEqual({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot(2, long, checks(tail)),
    });
  });
});
