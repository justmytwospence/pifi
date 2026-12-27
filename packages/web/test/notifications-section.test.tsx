// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationEntry,
  NotificationsSection,
} from "../src/features/settings/NotificationsSection";
import {
  notificationState,
  type PushStatus,
  refreshPushSubscription,
  unsubscribePush,
} from "../src/push";

const requestPermission = vi.fn(async () => "granted");
let permission = "granted";
let subscribed = true;
let testResult = { sent: 1, removed: 0, failed: 0 };
let posts: string[] = [];

const sub = {
  endpoint: "https://push.example/a",
  toJSON: () => ({ endpoint: "https://push.example/a", keys: { p256dh: "p", auth: "a" } }),
  unsubscribe: vi.fn(async () => {
    subscribed = false;
    return true;
  }),
};

beforeEach(() => {
  permission = "granted";
  subscribed = true;
  testResult = { sent: 1, removed: 0, failed: 0 };
  posts = [];
  localStorage.clear();
  vi.stubGlobal("Notification", {
    get permission() {
      return permission;
    },
    requestPermission,
  });
  vi.stubGlobal("PushManager", class {});
  Object.defineProperty(window, "PushManager", { value: class {}, configurable: true });
  const registration = {
    pushManager: { getSubscription: async () => (subscribed ? sub : null) },
  };
  Object.defineProperty(navigator, "serviceWorker", {
    value: { getRegistration: async () => registration },
    configurable: true,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") posts.push(`${method} ${url}`);
      const body = url.startsWith("/api/me/notification-settings")
        ? { awayAfterMinutes: 5 }
        : url === "/api/push/test"
          ? { ok: testResult.sent > 0, ...testResult }
          : { name: "Kitchen iPad" };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  requestPermission.mockClear();
  vi.unstubAllGlobals();
});

const view = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

describe("notification state", () => {
  const status: PushStatus = {
    permission: "granted",
    registered: true,
    device: "d",
    turnedOff: false,
  };

  it("names how the device stands", () => {
    expect(notificationState(status, false)).toBe("on");
    expect(notificationState(status, true)).toBe("install");
    expect(notificationState({ ...status, registered: false }, false)).toBe("reconnect");
    expect(notificationState({ ...status, registered: false, turnedOff: true }, false)).toBe(
      "enable",
    );
    expect(notificationState({ ...status, permission: "default" }, false)).toBe("enable");
    expect(notificationState({ ...status, permission: "denied" }, false)).toBe("blocked");
    expect(notificationState({ ...status, permission: "unsupported" }, false)).toBe("unsupported");
  });

  it("registers a granted subscription once per check and never after it is turned off", async () => {
    await Promise.all([refreshPushSubscription(), refreshPushSubscription()]);
    expect(posts).toEqual(["POST /api/push/subscriptions"]);
    await unsubscribePush();
    subscribed = true;
    posts = [];
    await expect(refreshPushSubscription()).resolves.toMatchObject({
      registered: false,
      turnedOff: true,
    });
    expect(posts).toEqual([]);
  });
});

describe("notifications UI", () => {
  it("shows the device's state in More without asking for permission", async () => {
    view(<NotificationEntry />);
    expect(await screen.findByText("On")).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/settings/notifications");
    cleanup();
    subscribed = false;
    view(<NotificationEntry />);
    expect(await screen.findByText("Reconnect notifications")).toBeTruthy();
    cleanup();
    permission = "denied";
    view(<NotificationEntry />);
    expect(await screen.findByText("Blocked in system settings")).toBeTruthy();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("names the device and the away delay, and calls a test accepted, not seen", async () => {
    view(<NotificationsSection />);
    expect(await screen.findByText("Subscribed as Kitchen iPad")).toBeTruthy();
    expect(await screen.findByText(/used for 5 minutes/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send test notification" }));
    expect(await screen.findByText(/not proof it was shown/)).toBeTruthy();
  });

  it("offers to reconnect when the push service forgot the subscription", async () => {
    testResult = { sent: 0, removed: 1, failed: 0 };
    view(<NotificationsSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Send test notification" }));
    expect(await screen.findByRole("button", { name: "Reconnect notifications" })).toBeTruthy();
    await waitFor(() => expect(sub.unsubscribe).toHaveBeenCalled());
  });
});
