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
async function family(page: Page, starter: string, started: string) {
  await rewriteSync(page, (_key, value) =>
    value && typeof value === "object" && value.id === started && "runtime" in value
      ? { ...value, startedBy: { kind: "session", sessionId: starter } }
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

    // Session list: the starter says it waits, and the started session is marked as started.
    const rows = page.getByTestId("navigator").getByTestId("session-row");
    await expect(
      rows.filter({ hasText: "Long transcript session" }).getByTestId("row-waiting"),
    ).toContainText("waiting on 1");
    await expect(
      rows.filter({ hasText: "Question session" }).getByTestId("row-started"),
    ).toBeVisible();

    // Inspector: a peek at the started session and a way to answer it from here.
    const panel = page.getByTestId("family-panel");
    await expect(panel).toBeVisible();
    const child = panel.getByTestId("family-child");
    await expect(child).toHaveCount(1);
    await expect(child).toContainText("awaited");
    await expect(child.getByRole("link", { name: "Needs your input" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("starter.png") });

    // The started session says who started it.
    await child.getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/code/${started}`));
    await expect(page.getByTestId("started-by-session")).toContainText(
      "Started by Long transcript session",
    );
    await page.screenshot({ path: info.outputPath("started.png") });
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
    await page.screenshot({ path: info.outputPath("attention.png") });

    await page.goto("/board");
    await expect(page.getByTestId("card-started-row").first()).toBeVisible();
    await expect(
      page.getByTestId("started-chip").filter({ hasText: "awaited" }).first(),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("board.png") });
  });
});
