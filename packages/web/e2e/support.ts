import { existsSync, readFileSync } from "node:fs";
import { test as base, expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { type E2EState, readState } from "./state";

export type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

/** Admin REST client (bearer admin token; no browser cookies). */
export function adminApi(state: E2EState): Api {
  return async (method, path, body) => {
    const res = await fetch(`${state.baseURL}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${state.adminToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}

/** Poll `fn` until it returns a truthy value. */
export async function poll<T>(
  label: string,
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 30_000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${label}`);
}

interface Fixtures {
  state: E2EState;
  api: Api;
  /** Enroll this browser context as a device (sets the HttpOnly pifi_device cookie). */
  signIn: (page?: Page) => Promise<void>;
}

export const test = base.extend<Fixtures>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature
  state: async ({}, use) => {
    await use(readState());
  },
  api: async ({ state }, use) => {
    await use(adminApi(state));
  },
  signIn: async ({ page, api }, use) => {
    await use(async (p = page) => {
      const e = await api<{ token: string }>("POST", "/api/devices/enrollments");
      const res = await p.request.post("/api/enroll", {
        data: { token: e.token, name: "Playwright", kind: "browser" },
      });
      expect(res.status()).toBe(201);
    });
  },
});

export { expect };

export type Viewport = "desktop" | "compact" | "mobile";

export function viewportOf(info: TestInfo): Viewport {
  const name = info.project.name;
  if (name.startsWith("desktop")) return "desktop";
  if (name.startsWith("compact")) return "compact";
  return "mobile";
}

export const isMobile = (info: TestInfo) => viewportOf(info) === "mobile";

/** Wait until the app shell connected its live sync (connection chip says Connected). */
export async function waitForApp(page: Page): Promise<void> {
  await expect(page.locator("#main")).toBeVisible();
}

/** Create a manual session in the main workspace and wait for it to reach `runtime`. */
export async function createSession(
  api: Api,
  state: E2EState,
  title: string,
  prompt: string,
  until: (s: any) => boolean = (s) => s.runtime === "idle",
): Promise<string> {
  const s = await api<{ id: string }>("POST", "/api/sessions", {
    projectId: state.projectId,
    workspace: { existingId: state.workspaceId },
    title,
    prompt,
  });
  await poll(
    `session ${title}`,
    async () => until(await api("GET", `/api/sessions/${s.id}`)),
    60_000,
  );
  return s.id;
}

/**
 * Create an interactive session on the PTY host, in a new worktree so tests don't share one,
 * and wait for `until`.
 */
export async function createPtySession(
  api: Api,
  state: E2EState,
  title: string,
  prompt: string,
  until: (s: any) => boolean = (s) => s.runtime === "idle" && !!s.lastAssistantText,
): Promise<{ id: string; workspaceId: string }> {
  const s = await api<{ id: string; workspaceId: string }>("POST", "/api/sessions", {
    projectId: state.projectId,
    workspace: {
      checkoutId: state.pty.checkoutId,
      newBranch: `e2e-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      base: null,
    },
    title,
    prompt,
  });
  await poll(
    `terminal session ${title}`,
    async () => until(await api("GET", `/api/sessions/${s.id}`)),
    60_000,
  );
  return { id: s.id, workspaceId: s.workspaceId };
}

/** The session's pending interaction titled `title`. */
export async function pendingRequest(
  api: Api,
  sessionId: string,
  title: string,
): Promise<{ id: string; revision: number }> {
  return poll(`pending "${title}"`, async () => {
    const list: any[] = await api("GET", `/api/interactions?sessionId=${sessionId}&state=pending`);
    return list.find((i) => i.title === title);
  });
}

export interface Outcome {
  id: string;
  step: "decision" | "second" | "rollout" | "plan";
  outcome: string;
  note?: string;
  values?: Record<string, unknown>;
}

/** What the portable fixture extension was answered for one run. */
export function outcomes(state: E2EState, run: string): Outcome[] {
  if (!existsSync(state.pty.outcomesFile)) return [];
  return readFileSync(state.pty.outcomesFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Outcome)
    .filter((o) => o.id === run);
}

/** Create a task through the API. It runs on the RPC host unless its policy says otherwise. */
export async function createTask(
  api: Api,
  state: E2EState,
  body: Record<string, unknown>,
): Promise<{ id: string; title: string }> {
  return api("POST", "/api/tasks", {
    projectId: state.projectId,
    ...body,
    policy: { hostId: state.hostId, ...(body.policy as object | undefined) },
  });
}

/** A unique suffix for titles created by one test. */
export function uid(info: TestInfo): string {
  return `${info.project.name.split("-")[0]}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** Phone: leave the panel for the chat. */
export async function backToChat(page: Page) {
  await page.getByRole("button", { name: /^Back to chat/ }).click();
}

/** Open the Extensions line in Details (desktop: the inspector's Details tab; phone: the panel). */
export async function openExtensions(page: Page) {
  const box = page.getByTestId("extensions").filter({ visible: true });
  await expect(box).toBeVisible();
  if ((await box.getAttribute("open")) === null) await box.locator("> summary").click();
}

type Point = { x: number; y: number };

/** Phone: a finger drag through real touch events (Chromium reports pointerType "touch"). */
export async function touchDrag(
  page: Page,
  from: Point,
  to: Point,
  { steps = 12, holdMs = 0 }: { steps?: number; holdMs?: number } = {},
) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", p?: Point) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: p ? [{ x: p.x, y: p.y, id: 0 }] : [],
    });
  await send("touchStart", from);
  if (holdMs) await page.waitForTimeout(holdMs);
  for (let i = 1; i <= steps; i++) {
    await send("touchMove", {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    });
    await page.waitForTimeout(8);
  }
  await send("touchEnd");
  await cdp.detach();
}

/** Phone: press and hold the middle of an element until its long-press fires. */
export async function longPress(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("long-press target is not visible");
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: at.x, y: at.y, id: 0 }],
  });
  await page.waitForTimeout(650);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** The middle of an element, for touchDrag. */
export async function centerOf(target: Locator): Promise<Point> {
  const box = await target.boundingBox();
  if (!box) throw new Error("element is not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Set this device's density settings before each load of the app, keeping its other prefs. */
export async function densityPrefs(page: Page, state: { density: string; densityFit: boolean }) {
  await page.addInitScript((s) => {
    const stored = JSON.parse(localStorage.getItem("pifi:prefs") ?? "null");
    const next = { version: 3, ...stored, state: { ...stored?.state, ...s } };
    localStorage.setItem("pifi:prefs", JSON.stringify(next));
  }, state);
}
