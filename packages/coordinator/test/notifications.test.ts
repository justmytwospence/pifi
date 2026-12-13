// @module-tag slow
import { createHash } from "node:crypto";
import type { PushPayload } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { BADGE_SETTLE_MS } from "../src/attention/notifications.js";
import { type PushSender, RETRY_AFTER_MS, requireService } from "../src/index.js";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

type Dev = { deviceId: string; credential: string; cookie: string | null };

/** Call the API as a device: bearer for terminals, cookie + CSRF headers for browsers. */
function as(d: Dev, method: string, path: string, body?: unknown) {
  if (d.credential) return t!.api(method, path, { token: d.credential, body });
  return t!.api(method, path, {
    cookie: d.cookie!,
    body,
    headers: { "x-pifi-request": "1", origin: t!.c.localUrl },
  });
}

interface Sent {
  endpoint: string;
  payload: PushPayload;
  topic: string;
}

const NAMES = ["phone", "legacyPhone", "androidTab", "laptop"] as const;

async function setup(
  fail: Record<string, number> = {},
  features: Partial<Record<(typeof NAMES)[number], string[]>> = {},
) {
  const sent: Sent[] = [];
  const calls: string[] = [];
  const sender: PushSender = async (sub, payload, _vapid, options) => {
    calls.push(sub.endpoint);
    if (fail[sub.endpoint])
      throw Object.assign(new Error("push failed"), { statusCode: fail[sub.endpoint] });
    sent.push({ endpoint: sub.endpoint, payload, topic: options.topic });
  };
  t = await startCoordinator({ pushSender: sender });
  const now = new Date(t.clock.now).toISOString();
  t.c.store.putProject({
    id: "prj_n",
    name: "Shop",
    repoIdentity: "local:n",
    defaultProfileId: null,
    defaultHostId: null,
    maxConcurrentRuns: 1,
    automationEnabled: true,
    setupCommand: null,
    checks: [],
    workspaceSharing: "single_writer",
    createdAt: now,
    updatedAt: now,
  });
  const devices = {
    phone: await enrollDevice(t, "pwa", "phone"),
    legacyPhone: await enrollDevice(t, "pwa", "legacy phone"),
    androidTab: await enrollDevice(t, "browser", "android tab"),
    laptop: await enrollDevice(t, "browser", "laptop"),
    term: await enrollDevice(t, "terminal", "terminal"),
  };
  const factor = { phone: "mobile", androidTab: "mobile", laptop: "desktop" } as const;
  for (const name of NAMES) {
    const r = await as(devices[name], "POST", "/api/push/subscriptions", {
      endpoint: `https://push.example/${name}`,
      keys: { p256dh: "p", auth: "a" },
      ...(name in factor ? { formFactor: factor[name as keyof typeof factor] } : {}),
      ...(features[name] ? { features: features[name] } : {}),
    });
    expect(r.status).toBe(201);
    expect(r.body.push).toEqual({ subscribed: true, permission: "granted" });
  }
  const router = requireService(t.c.ctx, "notifications");
  router.stop(); // drive it directly
  return { sent, calls, devices, router };
}

const names = (sent: Sent[]) => sent.map((s) => s.endpoint.split("/").pop()).sort();

function raiseQuestion(summary = "Pick a database", interactionId = "int_1") {
  return t!.c.attention.raise({
    reason: "needs_input",
    sessionId: "ses_n",
    projectId: "prj_n",
    interactionId,
    summary,
  });
}

function presence(
  deviceId: string,
  p: {
    interactedAgoMs?: number | null;
    viewing?: string | null;
    formFactor?: "mobile" | "desktop";
  },
) {
  const now = t!.clock.now;
  t!.c.ctx.presence.report(deviceId, {
    foreground: true,
    interactedAt:
      p.interactedAgoMs == null ? null : new Date(now - p.interactedAgoMs).toISOString(),
    viewing: p.viewing ? { sessionId: p.viewing } : null,
    ...(p.formFactor ? { formFactor: p.formFactor } : {}),
  });
}

describe("notification reconciler", () => {
  it("with nobody at a desktop, every subscription gets one rich notification", async () => {
    const { sent, router } = await setup();
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
    expect(sent[0]!.payload).toEqual({
      type: "show",
      title: "Shop · PiFi",
      body: "Needs input: Pick a database",
      tag: "session-ses_n",
      url: "/code/ses_n?interaction=int_1",
      renotify: true,
      timestamp: expect.any(Number),
      badge: 1,
    });
    await router.reconcile();
    expect(sent).toHaveLength(4); // nothing changed: nothing re-sent
  });

  it("a started session's notification names its starter; the tag stays the session's own", async () => {
    const { sent, router } = await setup();
    const creds = await enrollHost(t!);
    const h = await FakeHost.connect(t!, creds);
    await h.event("session.updated", hostSession("ses_boss", { title: "Planner" }));
    await h.event("session.updated", hostSession("ses_n", { title: "Helper" }));
    const helper = t!.c.store.sessions.require("ses_n");
    t!.c.store.putSession({
      ...helper,
      startedBy: { kind: "session", sessionId: "ses_boss" },
    });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    // The tag is the per-session identity (dedupe, delivery rows, closing); the family rides along
    // in `group`, so the starter appears in the text and the family root in its own field.
    expect(sent[0]!.payload).toMatchObject({
      type: "show",
      body: "Needs input: Pick a database · Started by Planner",
      tag: "session-ses_n",
      group: "ses_boss",
      groupTitle: "Planner",
    });
    await h.close();
  });

  it("a family's notifications carry the root's id as group; tag and topic stay per session", async () => {
    const { sent, router } = await setup();
    const creds = await enrollHost(t!);
    const h = await FakeHost.connect(t!, creds);
    for (const [id, title] of [
      ["ses_boss", "Planner"],
      ["ses_n", "Helper"],
      ["ses_grand", "Sub-helper"],
      ["ses_lone", "Alone"],
    ] as const) {
      await h.event("session.updated", hostSession(id, { title }));
    }
    const link = (id: string, starter: string) =>
      t!.c.store.putSession({
        ...t!.c.store.sessions.require(id),
        startedBy: { kind: "session", sessionId: starter },
      });
    link("ses_n", "ses_boss");
    link("ses_grand", "ses_n");
    for (const id of ["ses_n", "ses_grand", "ses_lone", "ses_boss"]) {
      t!.c.attention.raise({
        reason: "needs_input",
        sessionId: id,
        projectId: "prj_n",
        interactionId: `int_${id}`,
        summary: "Pick one",
      });
    }
    await router.reconcile();
    const laptop = sent
      .filter((s) => s.endpoint.endsWith("/laptop"))
      .map((s) => s.payload)
      .filter((p): p is Extract<PushPayload, { type: "show" }> => p.type === "show");
    const by = (tag: string) => laptop.find((p) => p.tag === tag)!;
    for (const tag of ["session-ses_n", "session-ses_grand", "session-ses_boss"]) {
      expect(by(tag)).toMatchObject({ group: "ses_boss", groupTitle: "Planner" });
    }
    expect(by("session-ses_lone")).not.toHaveProperty("group");
    expect(by("session-ses_lone")).not.toHaveProperty("groupTitle");
    // One push per session, each with its own topic (replacement and queueing are per session).
    const topics = sent.filter((s) => s.endpoint.endsWith("/laptop")).map((s) => s.topic);
    expect(new Set(topics).size).toBe(4);
    const grand = sent.find(
      (s) => s.endpoint.endsWith("/laptop") && s.payload.tag === "session-ses_grand",
    );
    expect(grand?.topic).toBe(
      createHash("sha256").update("session-ses_grand").digest("base64url").slice(0, 32),
    );
    await h.close();
  });

  it("a session joining or leaving a family is sent again, quietly, with its group", async () => {
    const { sent, router } = await setup();
    const creds = await enrollHost(t!);
    const h = await FakeHost.connect(t!, creds);
    await h.event("session.updated", hostSession("ses_boss", { title: "Planner" }));
    await h.event("session.updated", hostSession("ses_n", { title: "Helper" }));
    t!.c.attention.raise({
      reason: "needs_input",
      sessionId: "ses_boss",
      projectId: "prj_n",
      interactionId: "int_boss",
      summary: "Pick one",
    });
    const boss = () =>
      sent
        .filter((s) => s.endpoint.endsWith("/laptop") && s.payload.tag === "session-ses_boss")
        .map((s) => s.payload as Extract<PushPayload, { type: "show" }>);
    await router.reconcile();
    expect(boss()).toHaveLength(1);
    expect(boss()[0]).not.toHaveProperty("group");
    // The root starts a session: its notification is sent again with the family, without alerting.
    t!.c.store.putSession({
      ...t!.c.store.sessions.require("ses_n"),
      startedBy: { kind: "session", sessionId: "ses_boss" },
    });
    await router.reconcile();
    expect(boss()).toHaveLength(2);
    expect(boss()[1]).toMatchObject({ type: "show", group: "ses_boss", renotify: false });
    await router.reconcile();
    expect(boss()).toHaveLength(2);
    // Its only child is archived: it leaves the family, again quietly.
    t!.c.store.putSession({
      ...t!.c.store.sessions.require("ses_n"),
      archivedAt: new Date(t!.clock.now).toISOString(),
    });
    await router.reconcile();
    expect(boss()).toHaveLength(3);
    expect(boss()[2]).toMatchObject({ type: "show", renotify: false });
    expect(boss()[2]).not.toHaveProperty("group");
    await h.close();
  });

  it("while you are at a desktop only computers are notified; phones follow once you step away", async () => {
    const { sent, devices, router } = await setup();
    presence(devices.laptop.deviceId, { interactedAgoMs: 1000 });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]);
    t!.clock.advance(5 * 60_000 + 1000);
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
  });

  it("a Mac's host input counts as being at a desktop until the host goes away", async () => {
    const { sent, router } = await setup();
    t!.c.ctx.presence.noteHostActivity("hst_mac", 0);
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]);
    t!.c.ctx.hub.emit("host.disconnected", { hostId: "hst_mac" });
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
  });

  it("a terminal's input holds phones back too, and a phone's own input does not", async () => {
    const { sent, devices, router } = await setup();
    presence(devices.term.deviceId, { interactedAgoMs: 1000 });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]);
    const second = await setup();
    presence(second.devices.phone.deviceId, { interactedAgoMs: 1000, formFactor: "mobile" });
    raiseQuestion();
    await second.router.reconcile();
    expect(names(second.sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
  });

  it("a session you are watching gets no new notification until you stop", async () => {
    const { sent, devices, router } = await setup();
    const interactedAgoMs = 1000;
    presence(devices.laptop.deviceId, { interactedAgoMs, viewing: "ses_n" });
    raiseQuestion();
    await router.reconcile();
    expect(sent).toHaveLength(0);
    t!.clock.advance(5 * 60_000 + 1000);
    presence(devices.laptop.deviceId, { interactedAgoMs: 5 * 60_000 + 2000, viewing: "ses_n" });
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
  });

  it("updates in place, then clears everywhere when the wait ends", async () => {
    const { sent, router } = await setup();
    raiseQuestion();
    await router.reconcile();
    sent.length = 0;
    raiseQuestion("Pick a different database");
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    expect(sent[0]!.payload).toMatchObject({
      type: "show",
      body: "Needs input: Pick a different database",
      renotify: false,
    });
    sent.length = 0;
    t!.c.attention.resolve({ sessionId: "ses_n" });
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    expect(sent[0]!.payload).toEqual({ type: "clear", tag: "session-ses_n", badge: 0 });
    expect(t!.c.store.listDeliveries()).toEqual([]);
  });

  it("a new question replaces the old one and alerts again", async () => {
    const { sent, router } = await setup();
    raiseQuestion();
    await router.reconcile();
    sent.length = 0;
    t!.c.attention.resolve({ sessionId: "ses_n" });
    raiseQuestion("Second question", "int_2");
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    expect(sent[0]!.payload).toMatchObject({ type: "show", renotify: true, tag: "session-ses_n" });
    expect(sent.some((s) => s.payload.type === "clear")).toBe(false);
  });

  it("a new wait replacing one a phone still shows waits for you to step away", async () => {
    const { sent, router } = await setup();
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    sent.length = 0;
    // Back at a computer (say in herdr), with the old notification still on the phone.
    t!.c.ctx.presence.noteHostActivity("hst_mac", 0);
    t!.c.attention.resolve({ sessionId: "ses_n" });
    raiseQuestion("Second question", "int_2");
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]);
    t!.clock.advance(30_000);
    t!.c.ctx.presence.noteHostActivity("hst_mac", 0);
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]); // still held, nothing re-sent
    sent.length = 0;
    t!.clock.advance(5 * 60_000 + 1000);
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "legacyPhone", "phone"]);
    expect(sent[0]!.payload).toMatchObject({
      type: "show",
      renotify: true,
      body: "Needs input: Second question",
    });
  });

  it("acknowledging an item clears its notification", async () => {
    const { sent, router } = await setup();
    const a = raiseQuestion();
    await router.reconcile();
    sent.length = 0;
    t!.c.attention.acknowledge(a.id);
    await router.reconcile();
    expect(sent.map((s) => s.payload.type)).toEqual(["clear", "clear", "clear", "clear"]);
  });

  it("an unread session without a task notifies as finished, and viewing it clears that", async () => {
    const { sent, devices, router } = await setup();
    const creds = await enrollHost(t!);
    const h = await FakeHost.connect(t!, creds);
    await h.event("session.updated", hostSession("ses_u", { runtime: "running" }));
    await h.event(
      "session.updated",
      hostSession("ses_u", { runtime: "idle", lastAssistantText: "## Done\nAll good" }),
    );
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    expect(sent[0]!.payload).toMatchObject({
      type: "show",
      body: "Finished: Done",
      tag: "session-ses_u",
      url: "/code/ses_u",
    });
    sent.length = 0;
    presence(devices.laptop.deviceId, { interactedAgoMs: 0, viewing: "ses_u" });
    await router.reconcile();
    // Phones and computers with no app open cannot drop it silently: it quietly becomes the
    // session's latest words instead of a "Seen" or "Resolved" note.
    for (const s of sent)
      expect(s.payload).toEqual({
        type: "clear",
        tag: "session-ses_u",
        badge: 0,
        title: expect.any(String),
        body: "Done",
        url: "/code/ses_u",
      });
    expect(sent).toHaveLength(4);
    await h.close();
  });

  it("a device with the app open gets no notification, and its app closes ended ones", async () => {
    const { sent, devices, router } = await setup();
    const closed: { deviceId: string; tags: string[] }[] = [];
    const hub = t!.c.ctx.clientHub;
    const live = new Set([devices.phone.deviceId, devices.laptop.deviceId]);
    hub.deviceHas = (deviceId) => live.has(deviceId);
    hub.sendToDevice = (deviceId, _cap, msg) => {
      if (msg.type === "notifications.close") closed.push({ deviceId, tags: msg.tags });
      return true;
    };
    // The phone's app is in the foreground: in the app, so the wait shows there instead.
    presence(devices.phone.deviceId, { interactedAgoMs: 0, formFactor: "mobile" });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone"]);

    // The wait ends: the laptop's running app closes its notification, nothing is pushed there
    // and the phone, which never showed one, has nothing to clear.
    sent.length = 0;
    t!.c.attention.resolve({ sessionId: "ses_n" });
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "legacyPhone"]);
    expect(closed).toEqual([{ deviceId: devices.laptop.deviceId, tags: ["session-ses_n"] }]);
    expect(t!.c.store.listDeliveries()).toEqual([]);
  });

  it("a computer's visible but unfocused window still gets notifications", async () => {
    const { sent, devices, router } = await setup();
    t!.c.ctx.clientHub.deviceHas = () => true;
    t!.c.ctx.clientHub.sendToDevice = () => true;
    t!.c.ctx.presence.report(devices.laptop.deviceId, {
      foreground: true,
      focused: false,
      interactedAt: new Date(t!.clock.now).toISOString(),
      viewing: null,
      formFactor: "desktop",
    });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toContain("laptop");
    sent.length = 0;
    t!.c.attention.resolve({ sessionId: "ses_n" });
    t!.c.ctx.presence.report(devices.laptop.deviceId, {
      foreground: true,
      focused: true,
      interactedAt: new Date(t!.clock.now).toISOString(),
      viewing: null,
      formFactor: "desktop",
    });
    raiseQuestion("Another one", "int_2");
    await router.reconcile();
    expect(names(sent)).not.toContain("laptop");
  });

  it("seeing a session on one device clears its notification everywhere until a new wait", async () => {
    const { sent, devices, router } = await setup();
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toHaveLength(4);
    sent.length = 0;
    // Open in the foreground but untouched since before the question: not seen yet.
    presence(devices.laptop.deviceId, { interactedAgoMs: 60_000, viewing: "ses_n" });
    await router.reconcile();
    expect(sent).toHaveLength(0);
    t!.clock.advance(1000);
    presence(devices.laptop.deviceId, { interactedAgoMs: 0, viewing: "ses_n" });
    await router.reconcile();
    expect(sent.map((s) => s.payload)).toEqual(
      Array(4).fill({ type: "clear", tag: "session-ses_n", badge: 1, reason: "seen" }),
    );
    expect(t!.c.store.listDeliveries()).toEqual([]);
    // Looking away does not bring it back, nor do edits to the same wait.
    sent.length = 0;
    presence(devices.laptop.deviceId, { interactedAgoMs: 0 });
    t!.clock.advance(10 * 60_000);
    raiseQuestion("Pick a different database");
    await router.reconcile();
    expect(sent).toHaveLength(0);
    // A new question notifies again.
    t!.c.attention.resolve({ sessionId: "ses_n" });
    raiseQuestion("Second question", "int_2");
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
    expect(t!.c.store.getSetting("notifications.seen", null)).toEqual({});
  });

  it("does not send what began before the subscription or the baseline", async () => {
    const { sent, router } = await setup();
    raiseQuestion();
    t!.clock.advance(1000);
    const late = await enrollDevice(t!, "pwa", "late");
    await as(late, "POST", "/api/push/subscriptions", {
      endpoint: "https://push.example/late",
      keys: { p256dh: "p", auth: "a" },
    });
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
    const second = await setup();
    t!.c.store.setSetting("notifications.baseline", new Date(t!.clock.now + 10_000).toISOString());
    raiseQuestion();
    await second.router.reconcile();
    expect(second.sent).toHaveLength(0);
  });

  it("410 from the push service deletes the subscription", async () => {
    const { devices, router } = await setup({ "https://push.example/phone": 410 });
    raiseQuestion();
    await router.reconcile();
    expect(t!.c.store.listPushSubscriptions(devices.phone.deviceId)).toHaveLength(0);
    expect(t!.c.store.devices.require(devices.phone.deviceId).push.subscribed).toBe(false);
  });

  it("a failing endpoint is retried after a pause, not at once", async () => {
    const fail = { "https://push.example/laptop": 500 };
    const { sent, calls, router } = await setup(fail);
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).not.toContain("laptop");
    const attempts = calls.filter((c) => c.endsWith("laptop")).length;
    await router.reconcile();
    expect(calls.filter((c) => c.endsWith("laptop"))).toHaveLength(attempts);
    delete (fail as Record<string, number>)["https://push.example/laptop"];
    t!.clock.advance(RETRY_AFTER_MS + 1);
    await router.reconcile();
    expect(names(sent)).toContain("laptop");
  });

  it("routes raised attention end to end and serves VAPID and test pushes", async () => {
    const { sent, devices, router } = await setup();
    router.start();
    const key = await as(devices.phone, "GET", "/api/push/vapid-public-key");
    expect(typeof key.body.publicKey).toBe("string");
    expect(key.body.publicKey).toBe(
      (await t!.admin("GET", "/api/push/vapid-public-key")).body.publicKey,
    );
    t!.c.attention.raise({
      reason: "failed",
      taskId: "tsk_x",
      projectId: "prj_n",
      summary: "Launch failed",
    });
    await until(() => sent.length === 4);
    expect(sent[0]!.payload).toMatchObject({ tag: "task-tsk_x", url: "/tasks/tsk_x" });
    t!.c.attention.resolve({ taskId: "tsk_x" });
    await until(() => sent.length === 8);
    expect(sent[4]!.payload).toMatchObject({ type: "clear", tag: "task-tsk_x" });
    router.stop();

    const test = await as(devices.laptop, "POST", "/api/push/test");
    expect(test.body).toMatchObject({ ok: true, sent: 1 });
    expect(sent[8]!.payload).toMatchObject({ body: "Test notification from PiFi" });
    const none = await as(devices.term, "POST", "/api/push/test");
    expect(none.status).toBe(409);
    const del = await as(devices.laptop, "DELETE", "/api/push/subscriptions", {
      endpoint: "https://push.example/laptop",
    });
    expect(del.body.push.subscribed).toBe(false);
  });

  it("the away time is a setting that changes when phones are notified", async () => {
    const { sent, devices, router } = await setup();
    expect((await t!.admin("GET", "/api/me/notification-settings")).body).toEqual({
      awayAfterMinutes: 5,
    });
    const set = await t!.admin("PATCH", "/api/me/notification-settings", { awayAfterMinutes: 1 });
    expect(set.body).toEqual({ awayAfterMinutes: 1 });
    presence(devices.laptop.deviceId, { interactedAgoMs: 0 });
    raiseQuestion();
    await router.reconcile();
    expect(names(sent)).toEqual(["laptop"]);
    t!.clock.advance(61_000);
    await router.reconcile();
    expect(names(sent)).toEqual(["androidTab", "laptop", "legacyPhone", "phone"]);
    for (const bad of [0, 121, 1.5]) {
      const r = await t!.admin("PATCH", "/api/me/notification-settings", { awayAfterMinutes: bad });
      expect(r.status).toBe(400);
    }
    const old = await t!.admin("PATCH", "/api/me/notification-settings", { quietHours: null });
    expect(old.status).toBe(200);
    expect(old.body).toEqual({ awayAfterMinutes: 1 });
  });

  const REFRESH = ["badge.v2", "app-badge"];
  const phoneEndpoint = "https://push.example/phone";

  it("a phone whose app is in the background has ended notifications cleared by push", async () => {
    const { sent, devices, router } = await setup();
    const closed: string[] = [];
    const hub = t!.c.ctx.clientHub;
    hub.deviceHas = (deviceId) => deviceId === devices.phone.deviceId;
    hub.sendToDevice = (deviceId) => {
      closed.push(deviceId);
      return true;
    };
    raiseQuestion();
    await router.reconcile();
    sent.length = 0;
    // Its socket is still open, but it left the screen: no foreground lease.
    t!.c.ctx.presence.report(devices.phone.deviceId, {
      foreground: false,
      interactedAt: null,
      viewing: null,
      formFactor: "mobile",
    });
    t!.c.attention.resolve({ sessionId: "ses_n" });
    await router.reconcile();
    expect(sent.filter((x) => x.endpoint === phoneEndpoint).map((x) => x.payload.type)).toEqual([
      "clear",
    ]);
    expect(closed).not.toContain(devices.phone.deviceId);
  });

  it("a v2 subscription's badge counts sessions that need a look, not running ones", async () => {
    const { sent, router } = await setup({}, { phone: REFRESH });
    const creds = await enrollHost(t!);
    const h = await FakeHost.connect(t!, creds);
    await h.event("session.updated", hostSession("ses_r", { runtime: "running" }));
    await h.event("session.updated", hostSession("ses_u", { runtime: "running" }));
    await h.event(
      "session.updated",
      hostSession("ses_u", { runtime: "idle", lastAssistantText: "Done" }),
    );
    await router.reconcile();
    // A finished, unread session is on the icon; the one still running is not.
    const phone = sent.find((x) => x.endpoint === phoneEndpoint)!.payload;
    expect(phone).toMatchObject({ type: "show", badge: 1, badgeRev: expect.any(Number) });
    const legacy = sent.find((x) => x.endpoint.endsWith("legacyPhone"))!.payload;
    expect(legacy).toMatchObject({ type: "show", badge: 1 });
    expect(legacy).not.toHaveProperty("badgeRev");
    // Finished work still counts, but never send a separate 'Nothing waiting' summary.
    sent.length = 0;
    t!.c.store.setSubscriptionBadge(phoneEndpoint, 3);
    await router.reconcile();
    t!.clock.advance(BADGE_SETTLE_MS + 1000);
    await router.reconcile();
    expect(sent).toHaveLength(0);
    await h.close();
  });

  it("never wakes a sleeping phone just to say nothing is waiting", async () => {
    const { sent, devices, router } = await setup({}, { phone: REFRESH });
    t!.c.store.setSubscriptionBadge(phoneEndpoint, 3);
    await router.reconcile();
    t!.clock.advance(BADGE_SETTLE_MS + 1000);
    await router.reconcile();
    expect(sent).toHaveLength(0);
    // Don't claim a correction was delivered. The foreground app will actually clear it.
    const badge = () => t!.c.store.listPushSubscriptions(devices.phone.deviceId)[0]!.badge;
    expect(badge()).toBe(3);
    t!.c.ctx.clientHub.deviceHas = (deviceId) => deviceId === devices.phone.deviceId;
    presence(devices.phone.deviceId, { interactedAgoMs: 0, formFactor: "mobile" });
    await router.reconcile();
    expect(badge()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("a sleeping phone with a drifted badge gets one quiet refresh after it settles", async () => {
    const { sent, router } = await setup({}, { phone: REFRESH });
    raiseQuestion();
    await router.reconcile();
    sent.length = 0;
    t!.c.store.setSubscriptionBadge(phoneEndpoint, 3);
    await router.reconcile();
    expect(sent).toHaveLength(0);
    t!.clock.advance(BADGE_SETTLE_MS);
    await router.reconcile();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      endpoint: phoneEndpoint,
      payload: { type: "badge", tag: "pifi-summary", badge: 1, body: "1 waiting on you" },
    });
    await router.reconcile();
    expect(sent).toHaveLength(1);
  });

  it("an increase held while you are at a computer is not refreshed", async () => {
    const { sent, devices, router } = await setup({}, { phone: REFRESH });
    t!.c.store.setSubscriptionBadge(phoneEndpoint, 0);
    presence(devices.laptop.deviceId, { interactedAgoMs: 1000 });
    raiseQuestion();
    await router.reconcile();
    t!.clock.advance(BADGE_SETTLE_MS + 1000);
    presence(devices.laptop.deviceId, { interactedAgoMs: 1000 });
    await router.reconcile();
    expect(sent.filter((x) => x.endpoint === phoneEndpoint)).toHaveLength(0);
    t!.clock.advance(5 * 60_000);
    await router.reconcile();
    expect(sent.filter((x) => x.endpoint === phoneEndpoint)).toMatchObject([
      { payload: { type: "show", badge: 1 } },
    ]);
  });

  it("a phone whose app is open records the badge without a push", async () => {
    const { sent, devices, router } = await setup({}, { phone: REFRESH });
    t!.c.ctx.clientHub.deviceHas = (deviceId) => deviceId === devices.phone.deviceId;
    t!.c.ctx.clientHub.sendToDevice = () => true;
    presence(devices.phone.deviceId, { interactedAgoMs: 0, formFactor: "mobile" });
    t!.c.store.setSubscriptionBadge(phoneEndpoint, 5);
    raiseQuestion();
    await router.reconcile();
    expect(sent.filter((x) => x.endpoint === phoneEndpoint)).toHaveLength(0);
    expect(t!.c.store.listPushSubscriptions(devices.phone.deviceId)[0]!.badge).toBe(1);
  });
});
