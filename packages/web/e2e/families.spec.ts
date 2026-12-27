import type { Page } from "@playwright/test";
import { expect, test } from "./support";

/** Rewrite what the client socket receives with a JSON reviver. */
async function rewriteSync(page: Page, reviver: (key: string, value: any) => any) {
  await page.routeWebSocket("**/ws/client", (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message !== "string") return ws.send(message);
      try {
        ws.send(JSON.stringify(JSON.parse(message, reviver)));
      } catch {
        ws.send(message);
      }
    });
  });
}

/**
 * The browser stack has no session started by another session (that takes an agent's tool call),
 * so the client is told one was: the question session was started by the long one, which waits on
 * its reply.
 */
async function family(
  page: Page,
  starter: string,
  started: string,
  /** The starter was started by this session too. */
  starterOf?: string,
) {
  const startedBy: Record<string, string> = {
    [started]: starter,
    ...(starterOf ? { [starter]: starterOf } : {}),
  };
  await rewriteSync(page, (_key, value) =>
    value && typeof value === "object" && startedBy[value.id] && "runtime" in value
      ? { ...value, startedBy: { kind: "session", sessionId: startedBy[value.id] } }
      : value,
  );
  await page.route("**/api/session-families", (route) =>
    route.fulfill({
      json: {
        waits: [
          {
            id: "sub_e2e",
            sessionId: started,
            subscriberSessionId: starter,
            trigger: "launch",
            messageId: null,
            gate: "none",
            gateRounds: 0,
            createdAt: new Date().toISOString(),
          },
        ],
        outcomes: [],
      },
    }),
  );
}

test.describe("sessions that start sessions", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the starter shows what it waits on, lists and answers what it started", async ({
    page,
    state,
  }, info) => {
    const starter = state.sessions.long;
    const started = state.sessions.question;
    await family(page, starter, started);
    await page.goto(`/code/${starter}?tab=sessions`);

    // Header: the session it started needs the user (which outranks "Waiting on" at this width).
    await expect(page.getByTestId("child-needs-input")).toContainText("needs you");

    // Session list: the starter says it waits. The started session needs input, so it leads
    // under Needs you, and the started arrow shows only under the starter.
    const row = (id: string) =>
      page.getByTestId("navigator").locator(`[data-testid="session-row"][href^="/code/${id}"]`);
    await expect(row(starter).getByTestId("row-waiting")).toContainText("waiting on 1");
    await expect(
      page
        .getByTestId("session-group")
        .filter({ has: page.getByRole("heading", { name: "Needs you", exact: true }) })
        .getByTestId("session-row")
        .first(),
    ).toHaveAttribute("href", new RegExp(`^/code/${started}\\?interaction=`));
    await expect(row(started).getByTestId("row-started")).toHaveCount(0);

    // Sessions: a peek at the started session and a way to answer it from here.
    const panel = page.getByTestId("family-panel");
    await expect(panel).toBeVisible();
    const child = panel.getByTestId("family-child");
    await expect(child).toHaveCount(1);
    await expect(child).toContainText("awaited");
    await expect(child.getByRole("link", { name: "Needs your input" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("starter.png") });

    // The started session's menu leads back to who started it.
    await child.getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/code/${started}`));
    await page.getByRole("button", { name: "Session menu" }).click();
    const back = page.getByRole("menuitem", { name: "Started by Long transcript session" });
    await expect(back).toBeVisible();
    await page.screenshot({ path: info.outputPath("started.png") });
    await back.click();
    await expect(page).toHaveURL(new RegExp(`/code/${starter}$`));
  });

  test("its question is shown as blocking the starter, and the Board lists it", async ({
    page,
    state,
  }, info) => {
    await family(page, state.sessions.long, state.sessions.question);
    await page.goto("/attention");
    await expect(page.getByTestId("attention-blocking").first()).toContainText(
      "blocking Long transcript session",
    );
    await page.screenshot({ path: info.outputPath("activity.png") });

    await page.goto("/board");
    await expect(page.getByTestId("card-started-row").first()).toBeVisible();
    await expect(
      page.getByTestId("started-chip").filter({ hasText: "awaited" }).first(),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("board.png") });
  });

  test("family pills stay inside a narrow conversation header", async ({ page, state }, info) => {
    // Started by another session, waiting on the question session, which needs the user.
    await family(page, state.sessions.long, state.sessions.question, "ses_e2e_not_synced");
    await page.goto(`/code/${state.sessions.long}?tab=sessions`);
    await expect(page.getByTestId("family-panel")).toBeVisible();
    // The widest view beside the chat leaves the narrowest conversation column.
    const separator = page.getByRole("separator", { name: "Resize tools" });
    await separator.focus();
    await page.keyboard.press("End");
    const meta = page.getByTestId("session-meta");
    const header = page.locator("header").filter({ has: meta });
    const title = header.getByRole("heading", { level: 1 });
    const tools = header.getByRole("button", { name: /^Changes\b/ });
    await expect(header.getByTestId("child-needs-input")).toBeVisible();
    // Wider windows widen the column through the sizes where the pills must give up room.
    for (const width of [1440, 1520, 1600, 1680]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(title).toBeVisible();
      const box = (await header.boundingBox())!;
      const actionsBox = (await tools.boundingBox())!;
      const metaBox = (await meta.boundingBox())!;
      // Nothing spills out of the header or over the actions at its end, and the title keeps room.
      expect(await header.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
      expect(metaBox.x + metaBox.width).toBeLessThanOrEqual(actionsBox.x + 1);
      for (const id of ["waiting-on", "child-needs-input"]) {
        const pill = header.getByTestId(id);
        await expect(pill).toBeVisible();
        const b = (await pill.boundingBox())!;
        expect(b.x, `${id} at ${width}`).toBeGreaterThanOrEqual(box.x);
        expect(b.x + b.width, `${id} at ${width}`).toBeLessThanOrEqual(actionsBox.x + 1);
      }
      expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(48);
      await page.screenshot({ path: info.outputPath(`header-${width}.png`) });
    }
  });

  test("every view stays reachable when Tools is narrow and short", async ({ page, state }) => {
    await family(page, state.sessions.long, state.sessions.question);
    // Room for a view beside the chat, but not for the whole list at once.
    await page.setViewportSize({ width: 1440, height: 480 });
    await page.goto(`/code/${state.sessions.long}?tab=tools`);
    const inspector = page.getByTestId("inspector");
    const tools = inspector.getByTestId("tools");
    await expect(tools).toBeVisible();
    const separator = page.getByRole("separator", { name: "Resize tools" });
    await separator.focus();
    await page.keyboard.press("Home");
    const scroller = inspector
      .locator("[data-scroll-root]")
      .filter({ has: page.getByTestId("tools") });
    expect(await scroller.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
    expect(await scroller.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    // A family is running work: its view is in the first group, whole.
    const sessions = tools
      .getByRole("region", { name: "Running work", exact: true })
      .getByRole("button", { name: /^Sessions\b/ });
    await expect(sessions).toBeInViewport({ ratio: 1 });
    // A wheel over the list reaches its end, and a search reaches anything without one.
    const last = tools.getByRole("button", { name: /^Session info\b/ });
    await tools.hover();
    await page.mouse.wheel(0, 2000);
    await expect(last).toBeInViewport({ ratio: 1 });
    const search = page.getByRole("searchbox", { name: "Search tools" });
    await search.fill("subagents");
    await expect(last).toHaveCount(0);
    await sessions.click();
    await expect(page.getByTestId("family-panel")).toBeVisible();
  });
});
