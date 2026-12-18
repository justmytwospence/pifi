// @module-tag slow
import type { HostCommand } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectedArrival } from "../src/agents/messages.js";
import { requireService } from "../src/index.js";
import {
  enrollHost,
  FakeHost,
  hostSession,
  sleep,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";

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

const BRIDGE = {
  version: 1,
  runtimeId: "runtime-b",
  nativeSessionId: "native-ses_b",
  agentTools: true,
  messageDelivery: true,
  policyState: "unsupported",
  policyPhases: [],
};

const messages = () => requireService(t.c.ctx, "messages");
const starts = () =>
  host.commands
    .map((c) => c.command)
    .filter((c): c is Extract<HostCommand, { type: "session.start" }> => c.type === "session.start")
    .map((c) => c.sessionId);

/** A completion for `ses_b` (it always starts a turn), as a finished child's notice would be. */
function notice(id: string) {
  return messages().captureCompletion({
    id,
    senderSessionId: null,
    recipientSessionId: "ses_b",
    body: { reply: "done" },
    text: "Your child finished: done",
    createdAt: t.c.store.nowIso(),
  });
}

/** The host starts Pi and the bridge reports it live; messages are appended. */
function liveHost() {
  host.handler = (command) => {
    if (command.type === "session.start") {
      setTimeout(() => {
        void host.event(
          "session.updated",
          hostSession(command.sessionId, {
            terminal: true,
            runtime: "idle",
            endedBy: null,
            viewers: [],
            bridge: BRIDGE,
          }),
        );
      }, 20);
      return {
        nativeHandle: { sessionId: "native-ses_b", sessionFile: "/tmp/native-ses_b.jsonl" },
      };
    }
    if (command.type === "session.deliverMessage")
      return { messageId: command.messageId, state: "appended" };
    return null;
  };
}

describe("waking slept sessions for messages", () => {
  it("a message wakes a slept recipient and is delivered", async () => {
    liveHost();
    await host.event(
      "session.updated",
      hostSession("ses_b", { terminal: true, runtime: "stopped", endedBy: "slept", viewers: [] }),
    );
    const slept = t.c.store.sessions.require("ses_b");
    expect(expectedArrival(slept, "always", Date.now())).toEqual({
      arrival: "turn",
      note: "It is asleep and wakes for this message.",
    });
    // Nothing waits for it yet: it may sleep. A message for it keeps it from sleeping.
    expect(messages().hasPendingFor("ses_b")).toBe(false);
    const m = notice("msg_wake1");
    expect(messages().hasPendingFor("ses_b")).toBe(true);
    messages().wake();
    await until(() => messages().get(m.id)?.deliveryState === "appended", 10_000);
    // Woken once, though the scan ran many times meanwhile.
    expect(starts()).toEqual(["ses_b"]);
    expect(t.c.store.sessions.require("ses_b").runtime).toBe("idle");
    expect(messages().hasPendingFor("ses_b")).toBe(false);
  });

  it("a stopped (not slept) recipient is not woken", async () => {
    liveHost();
    await host.event(
      "session.updated",
      hostSession("ses_b", { terminal: true, runtime: "stopped", endedBy: "stopped", viewers: [] }),
    );
    expect(expectedArrival(t.c.store.sessions.require("ses_b"), "always", Date.now()).arrival).toBe(
      "when_resumed",
    );
    const m = notice("msg_wake2");
    messages().wake();
    await sleep(1500);
    expect(starts()).toEqual([]);
    expect(messages().get(m.id)?.deliveryState).toBe("deferred");
  });

  it("a failed wake is not retried at once", async () => {
    host.handler = (command) =>
      command.type === "session.start"
        ? { __error: { code: "internal", message: "Pi failed to start" } }
        : null;
    await host.event(
      "session.updated",
      hostSession("ses_b", { terminal: true, runtime: "stopped", endedBy: "slept", viewers: [] }),
    );
    notice("msg_wake3");
    messages().wake();
    await until(() => starts().length === 1, 10_000);
    // The scan runs every second; the next wake waits a minute.
    await sleep(2500);
    expect(starts()).toEqual(["ses_b"]);
    expect(t.c.store.sessions.require("ses_b").runtime).toBe("stopped");
  });
});
