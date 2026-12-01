// @module-tag slow
import type { PushPayload } from "@switchyard/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getService } from "../../src/index.js";
import { type Device, Integration, steps, type WsClient, waitFor } from "./harness.js";

/**
 * Spec §16/§19: notifications follow presence, with a stubbed web-push sender. Attention comes
 * from real Pi questions; presence comes from real `/ws/client` presence frames.
 */
describe("notification routing", { timeout: 180_000 }, () => {
  let env: Integration;
  let tablet: Device;
  let sid: string;
  const sockets: Record<string, WsClient> = {};
  const endpoint = (d: Device) => `https://push.example.test/${d.id}`;

  beforeAll(async () => {
    env = await Integration.create();
    const { terminal, desktop, mobile } = env.devices!;
    tablet = await env.enrollDevice("pwa", "Tablet");
    const formFactors = new Map([
      [desktop.id, "desktop"],
      [mobile.id, "mobile"],
    ]);
    for (const d of [desktop, mobile, tablet]) {
      await env.ok("POST", "/api/push/subscriptions", {
        as: d,
        body: {
          endpoint: endpoint(d),
          keys: { p256dh: "p256dh-key", auth: "auth-key" },
          ...(formFactors.has(d.id) ? { formFactor: formFactors.get(d.id) } : {}),
        },
      });
    }
    for (const d of [terminal, desktop, mobile, tablet]) sockets[d.id] = await env.connect(d);
    const s = await env.createSession(terminal, "", "Notify me");
    sid = s.id;
    await env.waitSession(sid, (x) => x.runtime === "idle", "idle");
  });
  afterAll(async () => {
    await env?.dispose();
  });

  const iso = (offsetMs = 0) => new Date(Date.now() + env.clockOffsetMs + offsetMs).toISOString();
  const reconcile = () => getService(env.c.ctx, "notifications")!.reconcile();

  async function presence(
    d: Device,
    p: { foreground: boolean; interactedAt: string | null; viewing: { sessionId: string } | null },
  ) {
    sockets[d.id]!.presence(p);
    await waitFor(() => {
      const row = env.c.store.listPresence().find((x) => x.deviceId === d.id);
      return (
        !!row &&
        row.interactedAt === p.interactedAt &&
        row.viewingSessionId === (p.viewing?.sessionId ?? null) &&
        (row.foregroundUntil !== null) === p.foreground
      );
    }, "presence stored");
  }

  async function ask() {
    await env.ok("POST", `/api/sessions/${sid}/prompt`, {
      as: env.devices!.terminal,
      body: { text: `Question ${steps("select", "done")}` },
    });
    return env.pendingInteraction(sid);
  }

  async function answer() {
    const q = await env.pendingInteraction(sid);
    const before = env.session(sid).lastActivityAt;
    await env.ok("POST", `/api/interactions/${q.id}/answer`, {
      as: env.devices!.desktop,
      body: { revision: q.revision, response: { kind: "form", values: { value: "Apple" } } },
    });
    await env.waitSession(
      sid,
      (x) =>
        x.runtime === "idle" &&
        x.lastActivityAt !== before &&
        /DONE/.test(x.lastAssistantText ?? ""),
      "answered and settled",
    );
  }

  const shows = (from: number): { endpoint: string; payload: PushPayload }[] =>
    env.pushes.slice(from).filter((p) => p.payload.type === "show");
  const clears = (from: number) => env.pushes.slice(from).filter((p) => p.payload.type === "clear");

  it("a session you are watching stays quiet through question and answer", async () => {
    const { desktop } = env.devices!;
    await presence(desktop, { foreground: true, interactedAt: iso(), viewing: { sessionId: sid } });
    const pushes = env.pushes.length;
    await ask();
    await answer();
    await reconcile();
    expect(env.pushes.length).toBe(pushes);
  });

  it("desktop first, then phones once you step away, one notification throughout", async () => {
    const { desktop, mobile } = env.devices!;
    await presence(desktop, { foreground: true, interactedAt: iso(), viewing: null });
    const pushes = env.pushes.length;
    const q = await ask();
    await waitFor(() => shows(pushes).length >= 1, "desktop notified");
    expect(shows(pushes).map((p) => p.endpoint)).toEqual([endpoint(desktop)]);
    expect(shows(pushes)[0]!.payload).toMatchObject({
      tag: `session-${sid}`,
      url: `/code/${sid}?interaction=${q.id}`,
    });

    // Nobody touches a computer for longer than the away time: the phone and tablet follow.
    env.clockOffsetMs = 6 * 60_000;
    try {
      await reconcile();
      await waitFor(
        () => new Set(shows(pushes).map((p) => p.endpoint)).size === 3,
        "phones notified",
      );
      expect(new Set(shows(pushes).map((p) => p.endpoint))).toEqual(
        new Set([endpoint(desktop), endpoint(mobile), endpoint(tablet)]),
      );

      // The turn finishes: the same notification becomes "Finished" on every device.
      await answer();
      await waitFor(
        () =>
          [desktop, mobile, tablet].every((d) =>
            shows(pushes).some(
              (p) =>
                p.endpoint === endpoint(d) &&
                p.payload.type === "show" &&
                p.payload.body.startsWith("Finished"),
            ),
          ),
        "finished shown everywhere",
      );

      // Opening the session on the phone clears it everywhere.
      const mark = env.pushes.length;
      await presence(mobile, {
        foreground: true,
        interactedAt: iso(),
        viewing: { sessionId: sid },
      });
      await waitFor(
        () =>
          new Set(clears(mark).map((p) => p.endpoint)).size === 3 &&
          env.c.store.listDeliveries().length === 0,
        "cleared everywhere",
      );
    } finally {
      env.clockOffsetMs = 0;
    }
  });

  it("every notification used the session tag", () => {
    const tags = new Set(env.pushes.map((p) => p.payload.tag));
    expect([...tags]).toEqual([`session-${sid}`]);
  });
});
