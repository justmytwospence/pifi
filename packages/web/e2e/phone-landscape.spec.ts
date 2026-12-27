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
async function setKeyboard(page: Page, open: boolean, pan = false) {
  await page.evaluate(
    ({ open, pan }) => {
      const vv = window.visualViewport!;
      if (open) {
        const h = Math.round(window.innerHeight * 0.45);
        Object.defineProperty(vv, "height", { configurable: true, get: () => h });
        if (pan) {
          const top = window.innerHeight - h;
          Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => top });
        }
      } else {
        Reflect.deleteProperty(vv, "height");
        Reflect.deleteProperty(vv, "offsetTop");
      }
      vv.dispatchEvent(new Event("resize"));
      if (pan) vv.dispatchEvent(new Event("scroll"));
    },
    { open, pan },
  );
}

/** The session's model, effort and context, behind the composer's one summary. */
async function openActivity(page: Page) {
  const composer = page.getByTestId("composer");
  await composer.getByRole("button", { name: /^Activity/ }).tap();
  const detail = composer.getByTestId("activity-detail");
  await expect(detail).toBeVisible();
  return detail;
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

/** Attach, the text and Send are one row, left to right. */
async function besideTheText(page: Page) {
  const composer = page.getByTestId("composer");
  const text = (await composer.getByRole("textbox", { name: "Message to Pi" }).boundingBox())!;
  const add = (await composer.getByRole("button", { name: "Add", exact: true }).boundingBox())!;
  const send = (await composer.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
  expect(add.x + add.width).toBeLessThanOrEqual(text.x + 1);
  expect(send.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
  for (const button of [add, send]) {
    expect(button.y).toBeLessThan(text.y + text.height);
    expect(button.y + button.height).toBeGreaterThan(text.y);
  }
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
    const activity = await openActivity(page);
    await activity.getByRole("button", { name: /^Model: / }).tap();
    expect(await hitsItself(page, "Model")).toBe(true);
    // Its search keeps the focus with the keyboard up: the row it lives in stays.
    const model = page.getByRole("dialog", { name: "Model" });
    const search = model.getByLabel("Search models");
    await search.fill("Mock 1");
    await setKeyboard(page, true, true);
    await expect(activity).toBeVisible();
    await expect(search).toBeFocused();
    const option = model.getByRole("button", { name: /Mock 1/ });
    expect(await hitsItself(page, "Model")).toBe(true);
    await option.tap({ trial: true });
    expect(
      await option.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const vv = window.visualViewport!;
        const y = (top + bottom) / 2;
        return (
          y >= vv.offsetTop &&
          y < vv.offsetTop + vv.height &&
          el.contains(document.elementFromPoint((left + right) / 2, y))
        );
      }),
    ).toBe(true);
    await setKeyboard(page, false);
    await page.keyboard.press("Escape");
    await activity.getByRole("button", { name: /^Context/ }).tap();
    expect(await hitsItself(page, "Context")).toBe(true);
  });

  test("a long result list keeps its search and last row reachable, and a question asks no model", {
    tag: "@smoke",
  }, async ({ page }) => {
    const writes: string[] = [];
    await open(page, "/code");
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/"))
        writes.push(new URL(r.url()).pathname);
    });
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const search = palette.getByRole("combobox", { name: "Search" });
    await search.fill("Go to");
    const options = palette.getByRole("option");
    expect(await options.count()).toBeGreaterThan(5);
    await options.last().scrollIntoViewIfNeeded();
    await expect(search).toBeInViewport({ ratio: 1 });
    await options.last().tap({ trial: true });

    // Search only searches: a question finds nothing and is not sent anywhere.
    await search.fill("? LONG-PALETTE-REPLY");
    await expect(palette.getByText("No results", { exact: true })).toBeVisible();
    await expect(options).toHaveCount(0);
    await search.press("Enter");
    await expect(palette).toBeVisible();
    expect(writes).toEqual([]);
  });

  test("the collapsed rail and conversation clear both side insets", { tag: "@smoke" }, async ({
    page,
    state,
  }) => {
    await page.addInitScript(() => {
      const saved = JSON.parse(localStorage.getItem("pifi:prefs") ?? '{"state":{},"version":3}');
      saved.state.railExpanded = true;
      localStorage.setItem("pifi:prefs", JSON.stringify(saved));
    });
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
    // One fixed rail: the older setting that expanded it is ignored, and kept.
    await expect(rail.getByRole("button", { name: /navigation labels/ })).toHaveCount(0);
    for (const control of [
      page.getByRole("button", { name: "Tools", exact: true }),
      page.getByRole("button", { name: "Session menu", exact: true }),
      page.getByTestId("composer").getByRole("button", { name: "Send", exact: true }),
    ]) {
      const box = await control.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width - INSET);
    }
    await (await openActivity(page)).getByRole("button", { name: /^Context/ }).tap();
    expect(await hitsItself(page, "Context")).toBe(true);
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("pifi:prefs")!).state.railExpanded),
    ).toBe(true);
  });

  test("the session list keeps its height", async ({ page, state }) => {
    await open(page, `/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    // The search waits behind its button; the host and scope menu is one row.
    await expect(nav.getByTestId("toggle-search")).toBeVisible();
    await expect(nav.getByRole("searchbox", { name: "Search sessions" })).toHaveCount(0);
    const filters = await nav.getByTestId("session-filters").boundingBox();
    expect(filters!.height).toBeLessThanOrEqual(48);
    // Inline titles, as iOS has at compact height.
    await expect(nav.getByRole("heading", { name: "Sessions", exact: true })).toHaveCSS(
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
    await besideTheText(page);
    // The box and the summary over it leave the conversation its height.
    const transcript = await page.getByTestId("transcript").boundingBox();
    const box = await composer.boundingBox();
    expect(box!.y - transcript!.y).toBeGreaterThanOrEqual(150);
    // Its controls stay clear of the home indicator.
    const card = await composer.getByTestId("composer-card").boundingBox();
    expect(card!.y + card!.height).toBeLessThanOrEqual(page.viewportSize()!.height - HOME);
  });

  test("while typing, the rows around the box step aside for the conversation", {
    tag: "@smoke",
  }, async ({ page, state }) => {
    await open(page, `/code/${state.sessions.long}`);
    const conversation = page.getByTestId("conversation");
    const header = conversation.locator("header").first();
    const activity = page.getByTestId("tracker-bar");
    await expect(header).toBeVisible();
    await expect(activity).toBeVisible();
    await page.getByRole("textbox", { name: "Message to Pi" }).focus();
    await setKeyboard(page, true);
    await expect(header).toBeHidden();
    await expect(activity).toBeHidden();
    await page.getByRole("textbox", { name: "Message to Pi" }).blur();
    await setKeyboard(page, false);
    await expect(header).toBeVisible();
    await expect(activity).toBeVisible();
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
    // The search stays in the list header, and the message is one row with its buttons.
    const nav = page.getByTestId("navigator");
    await expect(nav.getByRole("searchbox", { name: "Search sessions" })).toBeVisible();
    const composer = page.getByTestId("composer");
    await besideTheText(page);
    // A field focused at once is not taken for an on-screen keyboard: the header stays.
    await composer.getByRole("textbox", { name: "Message to Pi" }).focus();
    await expect(page.getByTestId("conversation").locator("header").first()).toBeVisible();
  });
});
