// @module-tag slow
import type { HostCommand } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

beforeEach(async () => {
  t = await startCoordinator({ sessionSleepTickMs: 0 });
  host = await FakeHost.connect(t, await enrollHost(t));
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
    .filter((c): c is Extract<HostCommand, { type: "session.stop" }> => c.type === "session.stop")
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
});
