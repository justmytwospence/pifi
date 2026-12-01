// @module-tag slow
import { afterEach, describe, expect, it } from "vitest";
import { AWAY_AFTER_MS } from "../src/index.js";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

function report(
  deviceId: string,
  p: {
    ago?: number | null;
    viewing?: string;
    formFactor?: "mobile" | "desktop";
    foreground?: boolean;
  },
) {
  t!.c.ctx.presence.report(deviceId, {
    foreground: p.foreground ?? true,
    interactedAt: p.ago == null ? null : new Date(t!.clock.now - p.ago).toISOString(),
    viewing: p.viewing ? { sessionId: p.viewing } : null,
    ...(p.formFactor ? { formFactor: p.formFactor } : {}),
  });
}

describe("presence service", () => {
  it("is at a desktop only for desktop input, host input, within the away time", async () => {
    t = await startCoordinator();
    const pres = t.c.ctx.presence;
    const web = await enrollDevice(t, "browser", "web");
    const phone = await enrollDevice(t, "browser", "android");
    const legacy = await enrollDevice(t, "pwa", "legacy");
    expect(pres.isAtDesktop()).toBe(false);
    report(phone.deviceId, { ago: 0, formFactor: "mobile" });
    report(legacy.deviceId, { ago: 0 });
    expect(pres.isAtDesktop()).toBe(false);
    report(web.deviceId, { ago: 1000 });
    expect(pres.isAtDesktop()).toBe(true);
    t.clock.advance(AWAY_AFTER_MS);
    expect(pres.isAtDesktop()).toBe(false);
    pres.noteHostActivity("hst_mac", 0);
    expect(pres.isAtDesktop()).toBe(true);
    pres.forgetHost("hst_mac");
    expect(pres.isAtDesktop()).toBe(false);
  });

  it("counts a session as viewed while the lease and recent input hold", async () => {
    t = await startCoordinator();
    const pres = t.c.ctx.presence;
    const web = await enrollDevice(t, "browser", "web");
    const focus = await enrollDevice(t, "cli", "cli");
    report(web.deviceId, { ago: 1000, viewing: "ses_a" });
    expect(pres.isViewed("ses_a")).toBe(true);
    expect(pres.isViewed("ses_b")).toBe(false);
    t.clock.advance(46_000);
    expect(pres.isViewed("ses_a")).toBe(false); // lease expired
    // A terminal's focus report has no input time: it counts while someone is at a desktop...
    report(web.deviceId, { ago: 1000 });
    pres.report(focus.deviceId, {
      foreground: true,
      interactedAt: null,
      viewing: { sessionId: "ses_f" },
      clientId: "herdr:x@mac",
    });
    expect(pres.isViewed("ses_f")).toBe(true);
    // ...and not once the desktop has been idle past the away time.
    t.clock.advance(AWAY_AFTER_MS);
    pres.report(focus.deviceId, {
      foreground: true,
      interactedAt: null,
      viewing: { sessionId: "ses_f" },
      clientId: "herdr:x@mac",
    });
    expect(pres.isViewed("ses_f")).toBe(false);
  });

  it("reports the next moment presence changes by the clock alone", async () => {
    t = await startCoordinator();
    const pres = t.c.ctx.presence;
    const web = await enrollDevice(t, "browser", "web");
    expect(pres.nextChangeAt()).toBeNull();
    report(web.deviceId, { ago: 0, viewing: "ses_a" });
    expect(pres.nextChangeAt()).toBe(t.clock.now + 45_000);
  });

  it("keeps the away time as a setting that applies at once", async () => {
    t = await startCoordinator();
    const pres = t.c.ctx.presence;
    let changed = 0;
    t.c.ctx.hub.on("presence.changed", () => changed++);
    expect(pres.settings()).toEqual({ awayAfterMinutes: 5 });
    expect(pres.updateSettings({ awayAfterMinutes: 2 })).toEqual({ awayAfterMinutes: 2 });
    expect(pres.awayAfterMs()).toBe(120_000);
    expect(changed).toBe(1);
    // A value in the pre-notification-rework shape reads as the default.
    t.c.store.setSetting("notificationSettings", {
      quietHours: null,
      privatePreviews: false,
      preferredDeviceId: null,
    });
    expect(pres.awayAfterMs()).toBe(AWAY_AFTER_MS);
  });

  it("accepts hostActivity.v1 from a host that offers it", async () => {
    t = await startCoordinator();
    const creds = await enrollHost(t);
    const h = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
    const welcome = await h.open({ features: ["hostActivity.v1"] });
    expect(welcome).toMatchObject({ type: "welcome", features: ["hostActivity.v1"] });
    h.ws.send(JSON.stringify({ type: "activity", idleMs: 1000 }));
    await until(() => t!.c.ctx.presence.isAtDesktop());
    h.ws.close();
    await until(() => !t!.c.ctx.presence.isAtDesktop());
  });
});
