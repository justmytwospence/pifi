// @module-tag slow
import { type DecisionRequest, STANDARD_CHOICES } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { requireService } from "../src/index.js";
import { buildOverview } from "../src/overseer/overview.js";
import { startCoordinator, type TestCoordinator } from "./helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
});

/** A requester core knows nothing about: the record and its routes must not care. */
const ask = (c: TestCoordinator, over: Record<string, unknown> = {}) =>
  requireService(c.c.ctx, "decisions").request({
    requester: { kind: "some_tool", id: "release-42" },
    projectId: null,
    title: "Ship v2 of the proxy?",
    body: "Breaking: the config key moved.",
    evidence: [{ label: "Release notes", value: "v2.0.0", url: "https://example.com/v2" }],
    choices: [
      { ...STANDARD_CHOICES.continue, label: "Ship" },
      STANDARD_CHOICES.snooze,
      STANDARD_CHOICES.always,
      STANDARD_CHOICES.skip,
      { id: "pin", kind: "custom", label: "Pin this version" },
    ],
    data: { tag: "v2.0.0" },
    ...over,
  });

describe("decision requests", () => {
  it("records a request from any requester and lists it", async () => {
    t = await startCoordinator();
    const d = ask(t);
    expect(d).toMatchObject({
      state: "open",
      answer: null,
      snoozedUntil: null,
      delivery: { kind: "internal" },
      data: { tag: "v2.0.0" },
    });
    const list = await t.admin("GET", "/api/decisions");
    expect(list.body.decisions.map((x: DecisionRequest) => x.id)).toEqual([d.id]);
    expect((await t.admin("GET", `/api/decisions/${d.id}`)).body.title).toBe(d.title);
    expect(buildOverview(t.c.ctx, {}).decisions).toEqual([
      { id: d.id, title: d.title, link: `/attention?decision=${d.id}` },
    ]);
    expect(() =>
      ask(t!, {
        choices: [STANDARD_CHOICES.continue, { ...STANDARD_CHOICES.skip, id: "continue" }],
      }),
    ).toThrow(/distinct ids/);
  });

  it("answers once, with the requester's own choice, and tells the requester", async () => {
    t = await startCoordinator();
    const d = ask(t);
    const heard: DecisionRequest[] = [];
    t.c.ctx.hub.on("decision.answered", (x) => heard.push(x));
    const bad = await t.admin("POST", `/api/decisions/${d.id}/answer`, { choice: "nope" });
    expect(bad.status).toBe(400);
    const r = await t.admin("POST", `/api/decisions/${d.id}/answer`, { choice: "pin" });
    expect(r.body).toMatchObject({
      state: "answered",
      answer: { choice: "pin", kind: "custom", deviceId: "dev_localadmin" },
    });
    expect(heard.map((x) => [x.id, x.answer?.choice, x.data])).toEqual([
      [d.id, "pin", { tag: "v2.0.0" }],
    ]);
    const again = await t.admin("POST", `/api/decisions/${d.id}/answer`, { choice: "continue" });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe("Already answered");
    expect((await t.admin("GET", "/api/decisions")).body.decisions).toEqual([]);
    expect((await t.admin("GET", "/api/decisions?state=all")).body.decisions).toHaveLength(1);
  });

  it("a snooze keeps it open and hidden until then; a withdrawn request cannot be answered", async () => {
    t = await startCoordinator();
    const d = ask(t);
    const heard: DecisionRequest[] = [];
    t.c.ctx.hub.on("decision.answered", (x) => heard.push(x));
    const r = await t.admin("POST", `/api/decisions/${d.id}/answer`, {
      choice: "snooze",
      hours: 2,
    });
    expect(r.body.state).toBe("open");
    expect(Date.parse(r.body.snoozedUntil) - t.clock.now).toBe(2 * 3_600_000);
    expect(heard).toEqual([]);
    const svc = requireService(t.c.ctx, "decisions");
    expect(svc.open()).toEqual([]);
    expect(svc.open({ includeSnoozed: true })).toHaveLength(1);
    t.clock.advance(2 * 3_600_000 + 1);
    expect(svc.open()).toHaveLength(1);
    svc.withdraw(d.id);
    expect(svc.get(d.id).state).toBe("withdrawn");
    const late = await t.admin("POST", `/api/decisions/${d.id}/answer`, { choice: "continue" });
    expect(late.status).toBe(409);
    expect(late.body.error.message).toBe("This no longer needs an answer");
    // Settled requests are forgotten after a while; open ones never.
    const open = ask(t);
    expect(svc.prune(90)).toBe(0);
    t.clock.advance(91 * 86_400_000);
    expect(svc.prune(90)).toBe(1);
    expect(svc.list("all").map((x) => x.id)).toEqual([open.id]);
    expect((await t.admin("GET", "/api/decisions?state=all&limit=1")).body.decisions).toHaveLength(
      1,
    );
  });
});
