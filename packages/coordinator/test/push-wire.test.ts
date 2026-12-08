import { PUSH_FEATURE, type PushPayload } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { declarativeOrigin, declarativePayload } from "../src/push.js";
import type { PushSubscriptionRow } from "../src/store.js";

const ORIGIN = "https://pifi.example";
const sub = (over: Partial<PushSubscriptionRow> = {}): PushSubscriptionRow => ({
  deviceId: "dev_1",
  endpoint: "https://web.push.apple.com/abc",
  subscription: { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "p", auth: "a" } },
  formFactor: "mobile",
  features: [PUSH_FEATURE.declarative],
  origin: ORIGIN,
  badge: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

describe("declarativeOrigin", () => {
  it("applies to Apple endpoints whose web app reported the feature and an origin", () => {
    expect(declarativeOrigin(sub())).toBe(ORIGIN);
    expect(declarativeOrigin(sub({ features: [] }))).toBeNull();
    expect(declarativeOrigin(sub({ origin: null }))).toBeNull();
    expect(declarativeOrigin(sub({ endpoint: "https://fcm.googleapis.com/x" }))).toBeNull();
  });
});

describe("declarativePayload", () => {
  it("wraps a show, quiet unless it renotifies, with the badge at both levels", () => {
    const p: PushPayload = {
      type: "show",
      title: "Shop · Fruit",
      body: "Needs input: Pick",
      tag: "session-1",
      url: "/code/1",
      renotify: false,
      badge: 2,
      badgeRev: 5,
    };
    const d = declarativePayload(p, ORIGIN);
    expect(d).toMatchObject({ ...p, web_push: 8030, mutable: true, app_badge: 2 });
    expect(d.notification).toEqual({
      title: "Shop · Fruit",
      body: "Needs input: Pick",
      tag: "session-1",
      navigate: `${ORIGIN}/code/1`,
      silent: true,
      mutable: true,
      app_badge: 2,
    });
    expect(
      (declarativePayload({ ...p, renotify: true }, ORIGIN).notification as { silent: boolean })
        .silent,
    ).toBe(false);
  });

  it("gives a clear without a title the default", () => {
    const d = declarativePayload({ type: "clear", tag: "t", badge: 0 }, ORIGIN);
    expect(d.app_badge).toBe(0);
    expect(d.notification).toEqual({
      title: "PiFi",
      tag: "t",
      navigate: `${ORIGIN}/attention`,
      silent: true,
      mutable: true,
      app_badge: 0,
    });
  });

  it("wraps a badge refresh quietly", () => {
    const d = declarativePayload(
      {
        type: "badge",
        tag: "pifi-summary",
        badge: 1,
        badgeRev: 3,
        title: "PiFi",
        body: "1 waiting on you",
        url: "/code",
      },
      ORIGIN,
    );
    expect(d.notification).toMatchObject({
      silent: true,
      navigate: `${ORIGIN}/code`,
      app_badge: 1,
    });
  });
});
