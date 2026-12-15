import type {
  AttentionItem,
  DecisionRequest,
  Session,
  SessionFamilies,
  SessionWait,
} from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  annotateAttention,
  attachDecisions,
  groupAttention,
  inboxRows,
  openAttentionCount,
} from "../src/features/attention/logic";
import { familyPills } from "../src/features/families/attentionFamily";
import { batchSummary } from "./fixtures";

const ses = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    title: `Title ${id}`,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as unknown as Session;
const startedBy = (sessionId: string) => ({ startedBy: { kind: "session", sessionId } });
const item = (id: string, sessionId: string, over: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  sessionId,
  taskId: null,
  projectId: null,
  reason: "needs_input",
  severity: "warning",
  summary: "Pick one",
  interactionId: null,
  deepLink: `/code/${sessionId}`,
  acknowledgedAt: null,
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const wait = (sessionId: string, subscriberSessionId: string) =>
  ({ sessionId, subscriberSessionId }) as unknown as SessionWait;
const fam = (...waits: SessionWait[]): SessionFamilies => ({ waits, outcomes: [] });
const byId = (...list: Session[]) => Object.fromEntries(list.map((s) => [s.id, s]));

describe("annotateAttention", () => {
  const sessions = byId(ses("boss"), ses("kid", startedBy("boss")), ses("solo"));

  it("names the starter of a started session's item", () => {
    const [a] = annotateAttention([item("a", "kid")], sessions, fam());
    expect(a).toMatchObject({ starter: { id: "boss", title: "Title boss" }, awaited: false });
  });

  it("is awaited only when the starter waits on that session", () => {
    expect(
      annotateAttention([item("a", "kid")], sessions, fam(wait("kid", "boss")))[0]!.awaited,
    ).toBe(true);
    // Someone else waits on it, or the starter waits on another session.
    expect(
      annotateAttention([item("a", "kid")], sessions, fam(wait("kid", "solo")))[0]!.awaited,
    ).toBe(false);
    expect(
      annotateAttention([item("a", "kid")], sessions, fam(wait("solo", "boss")))[0]!.awaited,
    ).toBe(false);
  });

  it("has a null title when the starter is not in the store", () => {
    const [a] = annotateAttention([item("a", "kid")], byId(ses("kid", startedBy("gone"))), fam());
    expect(a!.starter).toEqual({ id: "gone", title: null });
  });

  it("leaves an item for a session nobody started, or without a session, unchanged", () => {
    const items = [item("a", "solo"), item("b", "nope"), item("c", null as unknown as string)];
    expect(annotateAttention(items, sessions, fam(wait("solo", "boss")))).toEqual(
      items.map((a) => ({ ...a, starter: null, awaited: false })),
    );
  });

  it("ignores a session started by the Desk rather than a session", () => {
    const desk = byId(ses("kid", { startedBy: { kind: "overseer", sessionId: "desk" } }));
    expect(annotateAttention([item("a", "kid")], desk, fam())[0]!.starter).toBeNull();
  });
});

describe("groupAttention with awaited items", () => {
  it("puts awaited items first within each reason, keeping the rest in order", () => {
    const sessions = byId(ses("boss"), ses("k1", startedBy("boss")), ses("k2", startedBy("boss")));
    const items = annotateAttention(
      [
        item("plain1", "solo"),
        item("kid1", "k1"),
        item("fail", "k2", { reason: "failed" }),
        item("kid2", "k2"),
        item("plain2", "solo"),
      ],
      sessions,
      fam(wait("k2", "boss")),
    );
    const groups = groupAttention(items);
    expect(groups.needs_input.map((a) => a.id)).toEqual(["kid2", "plain1", "kid1", "plain2"]);
    expect(groups.failed.map((a) => a.id)).toEqual(["fail"]);
  });

  it("keeps plain items in their input order", () => {
    const items = [item("b", "x"), item("a", "y")];
    expect(groupAttention(items).needs_input.map((a) => a.id)).toEqual(["b", "a"]);
  });
});

describe("decision requests in the queue", () => {
  // Any requester: where a decision sits depends only on the session it concerns.
  const decision = (id: string, sessionId: string | null) =>
    ({ id, sessionId, requester: { kind: "some_tool", id }, title: id }) as DecisionRequest;

  it("sits with the item of the session it concerns, in that session's earliest group", () => {
    const items = [
      item("review", "k1", { reason: "ready_for_review" }),
      item("question", "k1"),
      item("other", "solo"),
    ];
    const { items: out, loose } = attachDecisions(items, [
      decision("d1", "k1"),
      decision("d2", "k1"),
      decision("free", null),
      decision("gone", "no-item"),
    ]);
    expect(out.map((a) => [a.id, a.decisions.map((d) => d.id)])).toEqual([
      ["review", []],
      ["question", ["d1", "d2"]],
      ["other", []],
    ]);
    expect(loose.map((d) => d.id)).toEqual(["free", "gone"]);
  });

  it("counts open items plus the awake decisions that sit with none of them", () => {
    const now = Date.parse("2026-11-02T10:00:00.000Z");
    const items = [
      item("a", "k1"),
      item("seen", "k2", { acknowledgedAt: "2026-11-02T09:00:00.000Z" }),
    ];
    const asleep = {
      ...decision("later", null),
      snoozedUntil: "2026-11-02T11:00:00.000Z",
    } as DecisionRequest;
    // "d1" sits with item a; "seen" is acknowledged, so its decision and "free" are loose.
    expect(
      openAttentionCount(
        items,
        [decision("d1", "k1"), decision("d2", "k2"), decision("free", null), asleep],
        now,
      ),
    ).toBe(3);
  });

  it("orders a group by one rule: what blocks something else first", () => {
    const sessions = byId(ses("boss"), ses("k1", startedBy("boss")), ses("k2", startedBy("boss")));
    const annotated = annotateAttention(
      [item("plain", "solo"), item("asks", "k1"), item("awaited", "k2"), item("last", "solo")],
      sessions,
      fam(wait("k2", "boss")),
    );
    const { items } = attachDecisions(annotated, [decision("d", "k1")]);
    expect(groupAttention(items).needs_input.map((a) => a.id)).toEqual([
      "asks",
      "awaited",
      "plain",
      "last",
    ]);
    // The decision keeps its family: the row still names the session that started it.
    expect(items.find((a) => a.id === "asks")).toMatchObject({
      starter: { id: "boss" },
      decisions: [{ id: "d" }],
    });
  });
});

describe("familyPills", () => {
  const sessions = byId(
    ses("boss"),
    ses("k1", { ...startedBy("boss"), createdAt: "2026-01-01T00:00:01.000Z" }),
    ses("k2", { ...startedBy("boss"), createdAt: "2026-01-01T00:00:02.000Z" }),
    ses("k3", { ...startedBy("boss"), createdAt: "2026-01-01T00:00:03.000Z", archivedAt: "x" }),
  );
  const att = (...list: AttentionItem[]) => Object.fromEntries(list.map((a) => [a.id, a]));

  it("shows nothing for a session with no family activity", () => {
    expect(familyPills(sessions.boss!, sessions, fam(), {})).toEqual({
      waitingOn: null,
      childNeedsInput: null,
    });
  });

  it("links the one session it waits on, and counts several", () => {
    const one = familyPills(sessions.boss!, sessions, fam(wait("k1", "boss")), {});
    expect(one.waitingOn).toEqual({
      label: "Waiting on Title k1",
      title: "Title k1",
      to: "/code/k1",
    });
    const two = familyPills(
      sessions.boss!,
      sessions,
      fam(wait("k1", "boss"), wait("k2", "boss")),
      {},
    );
    expect(two.waitingOn).toEqual({
      label: "Waiting on 2 sessions",
      title: "Title k1\nTitle k2",
      to: null,
    });
    // Two waits on one session still read as one.
    const twice = familyPills(
      sessions.boss!,
      sessions,
      fam(wait("k1", "boss"), wait("k1", "boss")),
      {},
    );
    expect(twice.waitingOn?.label).toBe("Waiting on Title k1");
  });

  it("names the first child with an open question, plus how many more", () => {
    const q = (id: string, sessionId: string, over: Partial<AttentionItem> = {}) =>
      item(id, sessionId, over);
    expect(familyPills(sessions.boss!, sessions, fam(), att(q("a", "k2"))).childNeedsInput).toEqual(
      {
        label: "Title k2 needs you",
        title: "Title k2",
        to: "/code/k2",
      },
    );
    const both = familyPills(sessions.boss!, sessions, fam(), att(q("a", "k2"), q("b", "k1")));
    expect(both.childNeedsInput).toMatchObject({ label: "Title k1 needs you +1", to: "/code/k1" });
  });

  it("shows a question from a session its child started, after its own children's", () => {
    const deep = byId(
      ...Object.values(sessions),
      ses("g1", { ...startedBy("k1"), createdAt: "2026-01-01T00:00:04.000Z" }),
      ses("g9", { ...startedBy("k3"), createdAt: "2026-01-01T00:00:05.000Z" }),
    );
    // Only the grandchild asks: the root's header shows it, and so does its starter's.
    expect(familyPills(deep.boss!, deep, fam(), att(item("a", "g1"))).childNeedsInput).toEqual({
      label: "Title g1 needs you",
      title: "Title g1",
      to: "/code/g1",
    });
    expect(familyPills(deep.k1!, deep, fam(), att(item("a", "g1"))).childNeedsInput?.to).toBe(
      "/code/g1",
    );
    // A child of its own leads; the grandchild is counted.
    expect(
      familyPills(deep.boss!, deep, fam(), att(item("a", "g1"), item("b", "k2"))).childNeedsInput,
    ).toMatchObject({ label: "Title k2 needs you +1", title: "Title k2\nTitle g1" });
    // Under an archived child nothing is looked for.
    expect(familyPills(deep.boss!, deep, fam(), att(item("a", "g9"))).childNeedsInput).toBeNull();
    // A starter loop ends, and never shows the session its own question.
    const loop = byId(ses("x", startedBy("y")), ses("y", startedBy("x")));
    expect(familyPills(loop.x!, loop, fam(), att(item("a", "y"))).childNeedsInput).toMatchObject({
      to: "/code/y",
    });
    expect(familyPills(loop.x!, loop, fam(), att(item("a", "x"))).childNeedsInput).toBeNull();
  });

  it("names a started session without a title", () => {
    const untitled = byId(ses("boss"), ses("k", { ...startedBy("boss"), title: "" }));
    expect(
      familyPills(untitled.boss!, untitled, fam(), att(item("a", "k"))).childNeedsInput,
    ).toMatchObject({ label: "A started session needs you", title: "A started session" });
  });

  it("ignores resolved items, other reasons, archived children and the session's own items", () => {
    const pills = familyPills(
      sessions.boss!,
      sessions,
      fam(),
      att(
        item("a", "k1", { resolvedAt: "x" }),
        item("b", "k1", { reason: "failed" }),
        item("c", "k3"),
        item("d", "boss"),
      ),
    );
    expect(pills.childNeedsInput).toBeNull();
  });
});

describe("inbox rows keep the family order", () => {
  const decision = (id: string, sessionId: string | null) =>
    ({ id, sessionId, requester: { kind: "some_tool", id }, title: id }) as DecisionRequest;
  const sessions = byId(ses("boss"), ses("k1", startedBy("boss")), ses("k2", startedBy("boss")));
  const batch = batchSummary("wki_1", { sessionIds: ["k1", "k2"] });

  it("lets a batch row lead where its awaited request sits, and keeps each child's starter", () => {
    const annotated = annotateAttention(
      [item("plain", "solo"), item("a", "k1"), item("b", "k2"), item("last", "solo")],
      sessions,
      fam(wait("k2", "boss")),
    );
    const inbox = inboxRows(annotated, [], {}, [batch], "open");
    // What another session waits on is first in its group: the batch row is there.
    expect(inbox.groups.needs_input.map((r) => r.key)).toEqual(["batch:wki_1", "plain", "last"]);
    const row = inbox.ordered[0]!;
    if (row.kind !== "batch") throw new Error("expected a batch row");
    expect(row.children.map((c) => c.key)).toEqual(["b", "a"]);
    expect(row.children[0]).toMatchObject({ item: { awaited: true, starter: { id: "boss" } } });
  });

  it("counts the way the nav badge does", () => {
    const items = [item("a", "k1"), item("b", "k2"), item("solo", "solo")];
    const open = [decision("d1", "k1"), decision("free", null)];
    const now = Date.parse("2026-11-02T10:00:00.000Z");
    const count = openAttentionCount(items, open, now, {}, [batch]);
    expect(count).toBe(
      inboxRows(annotateAttention(items, sessions, fam()), open, {}, [batch], "open", now).count,
    );
    // One batch row for its two sessions, the solo item and the loose decision.
    expect(count).toBe(3);
    // The same list without batches is the plain count.
    expect(openAttentionCount(items, open, now)).toBe(4);
  });
});
