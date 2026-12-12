import type { Page } from "@playwright/test";
import { expect, test } from "./support";

/**
 * A phone on its side gets the rail-and-panes layout with little height. Chromium reports no
 * safe-area insets, so the tests set the variables iOS fills from them on an iPhone 15 Pro: 59 px
 * on both sides (the Dynamic Island is on either one) and 21 px for the home indicator.
 *
 * The phone tests run in the landscape-852x393 project, the short desktop window in
 * desktop-1440x900; the @smoke ones gate CI (test:e2e:smoke).
 */

const INSET = 59;
const HOME = 21;

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.addStyleTag({
    content: `:root { --safe-left: ${INSET}px !important; --safe-right: ${INSET}px !important; --safe-bottom: ${HOME}px !important; }`,
  });
}

/** Simulate the on-screen keyboard by shrinking (or restoring) `visualViewport.height`. */
async function setKeyboard(page: Page, open: boolean) {
  await page.evaluate((open) => {
    const vv = window.visualViewport!;
    if (open) {
      const h = Math.round(window.innerHeight * 0.45);
      Object.defineProperty(vv, "height", { configurable: true, get: () => h });
    } else {
      delete (vv as unknown as { height?: number }).height;
    }
    vv.dispatchEvent(new Event("resize"));
  }, open);
}

/** The popover's middle is the popover itself, not something drawn over it or clipped away. */
async function hitsItself(page: Page, name: string): Promise<boolean> {
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  return dialog.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.height > 40 && !!hit && el.contains(hit);
  });
}

test.describe("phone on its side", () => {
  test.skip(({ isMobile }) => !isMobile, "Phone on its side only");
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the model picker opens above the row it sits in", { tag: "@smoke" }, async ({
    page,
    state,
  }) => {
    await open(page, `/code/${state.sessions.long}`);
    await expect(page.locator("html")).toHaveAttribute("data-short", "");
    const footer = page.getByTestId("status-footer");
    await footer.getByRole("button", { name: /^Model: / }).tap();
    expect(await hitsItself(page, "Model")).toBe(true);
    // Its search keeps the focus with the keyboard up: the row it lives in stays.
    const search = page.getByRole("dialog", { name: "Model" }).getByLabel("Search models");
    await search.focus();
    await setKeyboard(page, true);
    await expect(footer).toBeVisible();
    await expect(search).toBeFocused();
    await setKeyboard(page, false);
    await page.keyboard.press("Escape");
    await footer.getByRole("button", { name: /^Context/ }).tap();
    expect(await hitsItself(page, "Context")).toBe(true);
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
    // Inline titles, as iOS has at compact height.
    await expect(nav.getByText("All sessions", { exact: true }).first()).toHaveCSS(
      "font-size",
      "17px",
    );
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
    expect(box!.y - transcript!.y).toBeGreaterThanOrEqual(150);
    // Its controls stay clear of the home indicator.
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(page.viewportSize()!.height - HOME);
  });

  test("while typing, the rows around the box step aside for the conversation", {
    tag: "@smoke",
  }, async ({ page, state }) => {
    await open(page, `/code/${state.sessions.long}`);
    const conversation = page.getByTestId("conversation");
    const header = conversation.locator("header").first();
    const footer = page.getByTestId("status-footer");
    await expect(header).toBeVisible();
    await expect(footer).toBeVisible();
    await page.getByRole("textbox", { name: "Message to Pi" }).focus();
    await setKeyboard(page, true);
    await expect(header).toBeHidden();
    await expect(footer).toBeHidden();
    await expect(page.getByTestId("tracker-bar")).toBeHidden();
    await page.getByRole("textbox", { name: "Message to Pi" }).blur();
    await setKeyboard(page, false);
    await expect(header).toBeVisible();
    await expect(footer).toBeVisible();
  });
});

test.describe("a short desktop window", () => {
  test.skip(({ isMobile }) => isMobile, "Desktop only");
  test.use({ viewport: { width: 1280, height: 480 } });
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("keeps the desktop layout", { tag: "@smoke" }, async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-short", "");
    // The search stays in the list header, the buttons under the text.
    const nav = page.getByTestId("navigator");
    await expect(nav.getByRole("searchbox", { name: "Search sessions" })).toBeVisible();
    const composer = page.getByTestId("composer");
    const text = await composer.getByRole("textbox", { name: "Message to Pi" }).boundingBox();
    const buttons = await composer.getByTestId("composer-buttons").boundingBox();
    expect(buttons!.y).toBeGreaterThanOrEqual(text!.y + text!.height - 1);
    // A field focused at once is not taken for an on-screen keyboard: the header stays.
    await composer.getByRole("textbox", { name: "Message to Pi" }).focus();
    await expect(page.getByTestId("conversation").locator("header").first()).toBeVisible();
  });
});
