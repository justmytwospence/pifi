import type { Page } from "@playwright/test";
import {
  centerOf,
  createSession,
  createTask,
  expect,
  longPress,
  test,
  touchDrag,
  uid,
} from "./support";

test.skip(({ isMobile }) => !isMobile, "Phone gestures only");

async function findSessionForTouch(page: Page, title: string) {
  const nav = page.getByTestId("navigator");
  await nav.getByTestId("toggle-search").tap();
  await nav.getByRole("searchbox", { name: "Search sessions" }).fill(title);
  // Other specs share the seeded branch. Isolate the row before measuring touch coordinates.
  await expect(nav.getByTestId("session-row")).toHaveCount(1);
  const row = nav.getByTestId("session-row");
  await row.scrollIntoViewIfNeeded();
  return row;
}

test.describe("phone gestures", () => {
  test("swipe a session row left to archive it, and Undo brings it back", async ({
    page,
    api,
    signIn,
    state,
  }, info) => {
    await signIn();
    const title = `Swipe ${uid(info)}`;
    const id = await createSession(api, state, title, "Ready");
    await page.goto("/code");
    const row = await findSessionForTouch(page, title);
    const at = await centerOf(row);
    await touchDrag(page, { x: at.x + 140, y: at.y }, { x: at.x - 150, y: at.y });
    await expect(row).toHaveCount(0);
    expect((await api("GET", `/api/sessions/${id}`)).archivedAt).not.toBeNull();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await api("GET", `/api/sessions/${id}`)).archivedAt).toBeNull();
  });

  test("long-press a session row for its actions", async ({ page, api, signIn, state }, info) => {
    await signIn();
    const title = `Hold ${uid(info)}`;
    await createSession(api, state, title, "Ready");
    await page.goto("/code");
    const row = await findSessionForTouch(page, title);
    await longPress(page, row);
    const sheet = page.getByTestId("action-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    // The sheet's Cancel (the header's search has one too).
    await page.getByRole("button", { name: "Cancel" }).last().click();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/code$/);
  });

  test("swiping the task list changes column", async ({ page, api, signIn, state }, info) => {
    await signIn();
    await createTask(api, state, { title: `Ready ${uid(info)}`, state: "ready" });
    await page.goto("/tasks");
    await page.getByRole("tab", { name: /Ready/ }).tap();
    const list = page.getByRole("region", { name: "Board tasks" });
    const box = await list.boundingBox();
    if (!box) throw new Error("no list");
    const y = box.y + Math.min(box.height / 2, 200);
    await touchDrag(page, { x: box.x + box.width - 30, y }, { x: box.x + 30, y });
    await expect(page.getByRole("tab", { name: /In progress/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("a sideways drag over the chat opens nothing; Changes is a tap, and Back leads out", async ({
    page,
    api,
    signIn,
    state,
  }, info) => {
    await signIn();
    const title = `Panel ${uid(info)}`;
    await createSession(api, state, title, "Ready");
    await page.goto("/code");
    await (await findSessionForTouch(page, title)).tap();
    await expect(page.getByTestId("conversation")).toBeVisible();
    for (const [from, to] of [
      [320, 80],
      [80, 330],
    ] as const) {
      await touchDrag(page, { x: from, y: 300 }, { x: to, y: 300 });
      await expect(page.getByTestId("conversation")).toBeVisible();
      await expect(page.getByTestId("inspector")).toHaveCount(0);
    }
    await page.getByRole("button", { name: /^Changes\b/ }).tap();
    await expect(page.getByTestId("inspector")).toHaveAttribute("data-view", "changes");
    await expect(page.getByTestId("conversation")).toBeHidden();
    await page.goBack();
    await expect(page.getByTestId("conversation")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/code$/);
  });

  test("an empty Board column still swipes to the next", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/board");
    const first = page.getByRole("tab").first();
    await first.tap();
    await expect(first).toHaveAttribute("aria-selected", "true");
    await touchDrag(page, { x: 330, y: 650 }, { x: 60, y: 650 });
    await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  });

  test("the board's tab underline follows the swipe", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/board");
    const first = page.getByRole("tab").first();
    await first.tap();
    const bar = page.locator('[role="tablist"] > span[aria-hidden]');
    await page.waitForTimeout(300);
    const before = (await bar.boundingBox())!.x;
    const cdp = await page.context().newCDPSession(page);
    const at = (x: number) => [{ x, y: 650, id: 0 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(330) });
    for (let x = 320; x >= 200; x -= 10) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(x) });
    }
    const during = (await bar.boundingBox())!.x;
    expect(during).toBeGreaterThan(before + 10);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  });

  test("the next Board column slides in beside the current one", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/board");
    await page.getByRole("tab").first().tap();
    const next = page.locator("[data-board-lane]").nth(1);
    await expect(next).toBeHidden();
    const cdp = await page.context().newCDPSession(page);
    const at = (x: number) => [{ x, y: 650, id: 0 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(330) });
    for (let x = 320; x >= 180; x -= 10) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(x) });
    }
    // Mid-swipe the next column is on screen, its left edge 150 px in from the right.
    await expect(next).toBeVisible();
    const width = page.viewportSize()!.width;
    const x = (await next.boundingBox())!.x;
    expect(x).toBeGreaterThan(width - 200);
    expect(x).toBeLessThan(width - 100);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await next.boundingBox())?.x).toBe(0);
  });

  test("sliding a finger along the bottom bar opens the tab it lifts on", async ({
    page,
    signIn,
  }) => {
    await signIn();
    await page.goto("/code");
    const nav = page.getByRole("navigation", { name: "Primary" });
    const from = await centerOf(nav.getByRole("link").first());
    const to = await centerOf(nav.getByRole("link", { name: "More" }));
    await touchDrag(page, from, { x: to.x, y: from.y });
    await expect(page).toHaveURL(/\/more$/);
  });

  test("a bottom bar arranged in an older version is the fixed one, and keeps its setting", async ({
    page,
    signIn,
  }) => {
    await signIn();
    const stored = { navOrder: ["queue", "board", "code"], navBar: 2 };
    await page.addInitScript((nav) => {
      const saved = JSON.parse(localStorage.getItem("pifi:prefs") ?? '{"state":{},"version":3}');
      saved.state = { ...saved.state, ...nav };
      localStorage.setItem("pifi:prefs", JSON.stringify(saved));
    }, stored);
    await page.goto("/more");
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(nav.getByRole("link")).toHaveCount(3);
    await expect(nav.getByRole("link", { name: "Queue" })).toHaveCount(0);
    // The page it named is one tap away under More, and there is nothing left to arrange.
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await page
      .getByRole("main")
      .getByRole("link", { name: /^Queue\b/ })
      .tap();
    await expect(page).toHaveURL(/\/queue$/);
    expect(
      await page.evaluate(() => {
        const { navOrder, navBar } = JSON.parse(localStorage.getItem("pifi:prefs")!).state;
        return { navOrder, navBar };
      }),
    ).toEqual(stored);
  });

  test("a menu is a sheet that closes by dragging it down", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/code");
    await page.getByTestId("host-filter").tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(450); // the sheet slides in
    const box = await dialog.boundingBox();
    if (!box) throw new Error("no sheet");
    const from = { x: box.x + box.width / 2, y: box.y + 10 };
    await touchDrag(page, from, { x: from.x, y: from.y + 300 });
    await expect(dialog).toHaveCount(0);
  });

  test.describe("installed iOS app", () => {
    test.use({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });

    test("swipe from the left edge goes back from a session", async ({
      page,
      api,
      signIn,
      state,
    }, info) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "standalone", { value: true });
      });
      await signIn();
      const title = `Edge ${uid(info)}`;
      await createSession(api, state, title, "Ready");
      await page.goto("/code");
      await (await findSessionForTouch(page, title)).tap();
      await expect(page).toHaveURL(/\/code\/ses_/);
      await expect(page.getByTestId("conversation")).toBeVisible();
      // From a view over the chat it is the chat first, then the list.
      await page.getByRole("button", { name: /^Changes\b/ }).tap();
      await expect(page.getByTestId("inspector")).toBeVisible();
      await touchDrag(page, { x: 4, y: 400 }, { x: 300, y: 405 });
      await expect(page.getByTestId("conversation")).toBeVisible();
      await expect(page).toHaveURL(/\/code\/ses_/);
      await touchDrag(page, { x: 4, y: 400 }, { x: 300, y: 405 });
      await expect(page).toHaveURL(/\/code$/);
    });
  });
});
