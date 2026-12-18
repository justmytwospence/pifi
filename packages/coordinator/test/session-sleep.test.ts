// @module-tag slow
import type { HostCommand } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { subscribeToSession } from "../src/agents/session-outcomes.js";
import { requireService } from "../src/index.js";
import { SessionSleepService } from "../src/session-sleep.js";
import {
  enrollHost,
  FakeHost,
  hostSession,
  startCoordinator,
  type TestCoordinator,
} from "./helpers.js";

const MIN = 60_000;
const VIEWER = { id: "v1", clientId: null, paneId: null, machine: "mac", auto: false };

let t: TestCoordinator;
let host: FakeHost;

/** A host that checks sleep itself (`session.sleep.v1`) and agrees to every one. */
async function sleepingHost(features: string[] = ["agentRequests.v1", "session.sleep.v1"]) {
  const h = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  h.handler = (command) => (command.type === "session.sleep" ? { slept: true } : null);
  await h.open({ features });
  return h;
}

let creds: { hostId: string; credential: string };

beforeEach(async () => {
  t = await startCoordinator({ sessionSleepTickMs: 0 });
  creds = await enrollHost(t);
  host = await sleepingHost();
});

afterEach(async () => {
  await host.close();
  await t.cleanup();
});

const sleep = () => requireService(t.c.ctx, "sessionSleep");
const now = () => t.clock.now;
const stops = () =>
  host.commands
    .map((c) => c.command)
    .filter((c): c is Extract<HostCommand, { type: "session.sleep" }> => c.type === "session.sleep")
    .map((c) => c.sessionId);

/** A held terminal session, idle since now, reported by the host. */
async function held(id: string, over: Record<string, unknown> = {}) {
  await host.event(
    "session.updated",
    hostSession(id, {
      terminal: true,
      viewers: [],
      background: 0,
      lastActivityAt: new Date(now()).toISOString(),
      ...over,
    }),
  );
}

describe("SessionSleepService", () => {
  it("sleeps an idle held session with no viewers after the setting", async () => {
    await held("ses_a");
    expect(t.c.store.sessions.require("ses_a").background).toBe(0);
    await sleep().tick(now() + 59 * MIN);
    expect(stops()).toEqual([]);
    await sleep().tick(now() + 60 * MIN);
    expect(stops()).toEqual(["ses_a"]);
    // Stopped, not archived: opening or prompting it resumes it.
    expect(t.c.store.sessions.require("ses_a").archivedAt).toBeNull();
  });

  it("not with a viewer", async () => {
    await held("ses_a", { viewers: [{ ...VIEWER, leader: true, passive: false }] });
    t.clock.advance(120 * MIN);
    await sleep().tick();
    expect(stops()).toEqual([]);
    // The last viewer leaves: the clock starts then, not at its last activity.
    await held("ses_a", {
      viewers: [],
      lastActivityAt: new Date(now() - 120 * MIN).toISOString(),
    });
    await sleep().tick(now() + 30 * MIN);
    expect(stops()).toEqual([]);
    await sleep().tick(now() + 60 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("not with background work", async () => {
    await held("ses_a", { background: 2 });
    expect(t.c.store.sessions.require("ses_a").background).toBe(2);
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
    await held("ses_a", { background: 0 });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("not a task's session", async () => {
    await held("ses_a");
    const s = t.c.store.sessions.require("ses_a");
    t.c.store.putSession({ ...s, taskId: "tsk_x" });
    await held("ses_sub");
    t.c.store.putSession({ ...t.c.store.sessions.require("ses_sub"), provenance: "subagent" });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
  });

  it("not with an open question", async () => {
    await held("ses_a");
    t.c.store.putInteraction({
      id: "int_q",
      sessionId: "ses_a",
      revision: 1,
      source: { kind: "extension_ui", method: "confirm", piRequestIds: ["r1"] },
      adapterId: null,
      title: "Proceed?",
      presentation: { t: "text", text: "Proceed?" },
      state: "pending",
      resolution: null,
      createdAt: new Date(now()).toISOString(),
    });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
  });

  it("not a session that is starting", async () => {
    await held("ses_a", { runtime: "starting" });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
  });

  it("0 turns it off", async () => {
    const put = await t.admin("PUT", "/api/settings/sessions", { sleepIdleAfterMinutes: 0 });
    expect(put.status).toBe(200);
    expect(put.body.sleepIdleAfterMinutes).toBe(0);
    await held("ses_a");
    await sleep().tick(now() + 10_000 * MIN);
    expect(stops()).toEqual([]);
  });

  it("a coordinator restart does not sleep a session at once", async () => {
    await held("ses_a");
    t.clock.advance(120 * MIN);
    // A new service, as after a restart: what it remembers is gone.
    sleep().stop();
    const fresh = new SessionSleepService(t.c.ctx, { tickMs: 0 });
    fresh.start();
    try {
      await fresh.tick();
      expect(stops()).toEqual([]);
      await fresh.tick(now() + 60 * MIN);
      expect(stops()).toEqual(["ses_a"]);
    } finally {
      fresh.stop();
    }
  });

  it("not while a started session is still working", async () => {
    await held("ses_a");
    await held("ses_child", { runtime: "running" });
    t.c.store.putSession({
      ...t.c.store.sessions.require("ses_child"),
      startedBy: { kind: "session", sessionId: "ses_a" },
    });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
    // Its child finished: nothing is on its way to it any more.
    await held("ses_child", { runtime: "stopped" });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("not while it awaits a reply", async () => {
    await held("ses_a");
    const sub = subscribeToSession(t.c.store, {
      sessionId: "ses_other",
      subscriber: { kind: "session", sessionId: "ses_a" },
      trigger: "message",
      messageId: "msg_awaited",
    });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
    t.c.store.st
      .get("UPDATE session_subscriptions SET resolved_at = ? WHERE id = ?")
      .run(t.c.store.nowIso(), sub);
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("not with a message waiting for it", async () => {
    await held("ses_a");
    const m = requireService(t.c.ctx, "messages").captureCompletion({
      id: "msg_for_a",
      senderSessionId: null,
      recipientSessionId: "ses_a",
      body: { reply: "done" },
      text: "Finished: done",
      createdAt: t.c.store.nowIso(),
    });
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual([]);
    t.c.store.st
      .get("UPDATE agent_messages SET delivery_state = 'appended' WHERE id = ?")
      .run(m.id);
    await sleep().tick(now() + 120 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("a mirror's view does not keep it awake", async () => {
    await held("ses_a", { viewers: [{ ...VIEWER, auto: true, leader: true, passive: false }] });
    await sleep().tick(now() + 60 * MIN);
    expect(stops()).toEqual(["ses_a"]);
  });

  it("uses the coordinator's clock", async () => {
    // A host whose clock runs a day ahead: its activity times say nothing about idle time here.
    await held("ses_a", { lastActivityAt: new Date(now() + 24 * 60 * MIN).toISOString() });
    // And one a day behind: not idle for a day, only since the coordinator saw it change.
    await held("ses_b", { lastActivityAt: new Date(now() - 24 * 60 * MIN).toISOString() });
    await sleep().tick(now() + 30 * MIN);
    expect(stops()).toEqual([]);
    // New activity on ses_b starts its clock again.
    t.clock.advance(30 * MIN);
    await held("ses_b", { lastActivityAt: new Date(now() - 24 * 60 * MIN + MIN).toISOString() });
    await sleep().tick(now() + 30 * MIN);
    expect(stops()).toEqual(["ses_a"]);
    await held("ses_a", {
      runtime: "stopped",
      endedBy: "slept",
      lastActivityAt: new Date(now() + 24 * 60 * MIN).toISOString(),
    });
    await sleep().tick(now() + 60 * MIN);
    expect(stops()).toEqual(["ses_a", "ses_b"]);
  });

  it("only on hosts that can check", async () => {
    await host.close();
    host = await sleepingHost(["agentRequests.v1"]);
    await held("ses_a");
    await sleep().tick(now() + 120 * MIN);
    // Neither asked to sleep nor stopped: an older host cannot see a draft or a dialog.
    expect(host.commands.map((c) => c.command.type)).toEqual([]);
  });

  it("a host that keeps it awake is asked again later", async () => {
    host.handler = (command) =>
      command.type === "session.sleep" ? { slept: false, reason: "unsent draft" } : null;
    await held("ses_a");
    await sleep().tick(now() + 60 * MIN);
    await sleep().tick(now() + 61 * MIN);
    expect(stops()).toEqual(["ses_a", "ses_a"]);
    expect(t.c.store.sessions.require("ses_a").runtime).toBe("idle");
  });
});
