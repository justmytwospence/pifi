import type { Page } from "@playwright/test";
import { expect, test } from "./support";

/**
 * A phone on its side gets the rail-and-panes layout with little height. Chromium reports no
 * safe-area insets, so the tests set the variables iOS fills from them (59 px beside the Dynamic
 * Island on an iPhone 15 Pro).
 */
test.skip(({ isMobile }) => !isMobile, "Phone on its side only");

const INSET = 59;

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.addStyleTag({
    content: `:root { --safe-left: ${INSET}px !important; --safe-right: ${INSET}px !important; }`,
  });
}

test.describe("phone on its side", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the rail keeps clear of the sensor housing and scrolls to its last item", async ({
    page,
    state,
  }) => {
    await open(page, `/code/${state.sessions.long}`);
    const rail = page.getByTestId("rail");
    await expect(rail).toBeVisible();
    const width = page.viewportSize()!.width;
    for (const link of await rail.getByRole("link").all()) {
      const box = await link.boundingBox();
      if (box) expect(box.x).toBeGreaterThanOrEqual(INSET);
    }
    // The content keeps clear of the right inset (the housing is there when turned the other way).
    const conversation = await page.getByTestId("conversation").boundingBox();
    expect(conversation!.x + conversation!.width).toBeLessThanOrEqual(width - INSET);
    // Too short for every item: the rail scrolls instead of cutting off its end.
    const expand = rail.getByRole("button", { name: "Expand navigation labels" });
    await expand.scrollIntoViewIfNeeded();
    await expect(expand).toBeInViewport();
  });

  test("the session list keeps its height", async ({ page, state }) => {
    await open(page, `/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    // The search waits behind its button; the filters stay on one row.
    await expect(nav.getByTestId("toggle-search")).toBeVisible();
    await expect(nav.getByRole("searchbox", { name: "Search sessions" })).toHaveCount(0);
    const filters = await nav.getByTestId("session-filters").boundingBox();
    expect(filters!.height).toBeLessThanOrEqual(48);
    const header = await nav.getByTestId("navigator-header").boundingBox();
    expect(header!.height).toBeLessThanOrEqual(110);
    await nav.getByTestId("toggle-search").tap();
    await expect(nav.getByRole("searchbox", { name: "Search sessions" })).toBeFocused();
  });

  test("the composer has its buttons beside the text", async ({ page, state }) => {
    await open(page, `/code/${state.sessions.long}`);
    const composer = page.getByTestId("composer");
    const text = await composer.getByRole("textbox", { name: "Message to Pi" }).boundingBox();
    const buttons = await composer.getByTestId("composer-buttons").boundingBox();
    expect(buttons!.x).toBeGreaterThanOrEqual(text!.x + text!.width - 1);
    expect(buttons!.y).toBeLessThan(text!.y + text!.height);
    // The line under the box stays one row, and the conversation keeps the height.
    const footer = await composer.getByTestId("status-footer").boundingBox();
    expect(footer!.height).toBeLessThanOrEqual(48);
    const transcript = await page.getByTestId("transcript").boundingBox();
    const box = await composer.boundingBox();
    expect(box!.y - transcript!.y).toBeGreaterThanOrEqual(160);
  });
});
