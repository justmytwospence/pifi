import { createHash } from "node:crypto";
import { expect, test } from "./support";

test("@smoke session host queue shows read-only job details", async ({
  page,
  signIn,
  state,
  api,
}) => {
  await signIn();
  const session = await api<{ nativeHandle?: { sessionId?: string } }>(
    "GET",
    `/api/sessions/${state.sessions.long}`,
  );
  expect(session.nativeHandle?.sessionId).toBeTruthy();
  const ownerKey = createHash("sha256")
    .update(`pi-activity-v1\0${session.nativeHandle?.sessionId}`)
    .digest("hex");
  const writes: string[] = [];
  await page.route(`**/api/hosts/${encodeURIComponent(state.hostId)}/activity`, async (route) => {
    const now = Date.now();
    await route.fulfill({
      json: {
        state: "available",
        ageMs: 0,
        view: {
          version: 1,
          sampledAt: now,
          memory: "normal",
          partial: false,
          cpuCount: 8,
          busyPercent: 25,
          jobs: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              ownerKey,
              project: "My project",
              label: "Own job",
              state: "running",
              load: "bounded",
              submittedAt: now - 10000,
              startedAt: now - 5000,
              workers: 2,
            },
            {
              id: "22222222-2222-4222-8222-222222222222",
              ownerKey: "a".repeat(64),
              project: "Other project",
              label: "Foreign job",
              state: "queued",
              load: "bulk",
              submittedAt: now - 20000,
              reason: "CPU busy",
              ahead: 1,
            },
          ],
        },
      },
    });
  });
  // Details keeps its Host queue button; Tools lists the same queue as a view.
  await page.goto(`/code/${state.sessions.long}?tab=task`);
  page.on("request", (request) => {
    if (request.url().includes("/api/") && !["GET", "HEAD"].includes(request.method()))
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.locator('[data-panel="task"]').getByRole("button", { name: "Host queue" }).click();
  const dialog = page.getByRole("dialog", { name: "Host queue" });
  await expect(dialog.getByText("CPU 25% of 8", { exact: false })).toBeVisible();
  const own = dialog.getByRole("button", { name: /My project · Own job/ });
  await expect(own).toContainText("This session");
  const foreign = dialog.getByRole("button", { name: /Other project · Foreign job/ });
  await expect(foreign).not.toContainText("This session");
  await foreign.click();
  await expect(dialog.getByText("Reason: CPU busy")).toBeVisible();
  await expect(dialog.getByText("Request: bulk")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /stop|cancel|rerun|logs/i })).toHaveCount(0);
  await own.click();
  await expect(dialog.getByText("Request: bounded · 2 workers")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByTestId("tools")
    .getByRole("button", { name: /^Host queue\b/ })
    .click();
  await expect(
    page.getByTestId("inspector").getByRole("button", { name: /My project · Own job/ }),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

test("@smoke settings queue is idle until opened, stops when hidden and handles network failure", async ({
  page,
  signIn,
  state,
}) => {
  await signIn();
  let requests = 0;
  let fail = false;
  await page.route(`**/api/hosts/${encodeURIComponent(state.hostId)}/activity`, async (route) => {
    requests++;
    if (fail) return route.abort("failed");
    return route.fulfill({
      json: {
        state: "available",
        ageMs: 0,
        view: { version: 1, sampledAt: Date.now(), memory: "normal", partial: false, jobs: [] },
      },
    });
  });
  await page.goto(`/settings/hosts/${state.hostId}`);
  const button = page.getByRole("button", { name: "Host queue" });
  await expect(button).toBeVisible();
  expect(requests).toBe(0);
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Host queue" });
  await expect(dialog.getByText("No active jobs reported")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(dialog.getByText("No recent host data")).toBeVisible();
  const hiddenRequests = requests;
  await page.waitForTimeout(5500);
  expect(requests).toBe(hiddenRequests);
  fail = true;
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(dialog.getByText("Host activity unavailable")).toBeVisible();
  expect(requests).toBeGreaterThan(hiddenRequests);
  await dialog.getByRole("button", { name: "Close" }).click();
  const closedRequests = requests;
  await page.waitForTimeout(5500);
  expect(requests).toBe(closedRequests);
});
