import { expect, test } from "./support";

test.skip(({ isMobile }) => !isMobile, "The phone shell only");

const APP_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 PiFiApp/0.0 (ios)";

test.describe("phone shell", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the tab bar shows every label and New session beside it", { tag: "@smoke" }, async ({
    page,
  }) => {
    await page.goto("/code");
    await expect(page.locator("html")).toHaveAttribute("data-platform", "web");
    const bar = page.getByRole("navigation", { name: "Primary" });
    for (const label of ["Sessions", "Board", "Attention", "Ask", "More"]) {
      await expect(bar.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(bar.getByTestId("new-session")).toBeVisible();
  });

  test("a session keeps the list underneath as it was", async ({ page }) => {
    await page.goto("/code");
    const search = page.getByTestId("toggle-search");
    await search.tap();
    const field = page.getByRole("searchbox", { name: "Search sessions" });
    await field.fill("main");
    const row = page.getByTestId("session-row").first();
    await row.tap();
    await expect(page).toHaveURL(/\/code\/ses_/);
    await page.getByRole("link", { name: "Back to sessions" }).tap();
    await expect(page).toHaveURL(/\/code$/);
    await expect(page.getByRole("searchbox", { name: "Search sessions" })).toHaveValue("main");
  });

  test("session rows are cards on the page", async ({ page }) => {
    await page.goto("/code");
    const row = page.getByTestId("session-row").first();
    await expect(row).toBeVisible();
    const colors = await row.evaluate((el) => {
      const card = el.closest(".touch-pan-y") ?? el;
      const probe = (v: string) => {
        const s = document.createElement("span");
        s.style.color = `var(${v})`;
        document.body.append(s);
        const c = getComputedStyle(s).color;
        s.remove();
        return c;
      };
      return {
        card: getComputedStyle(card).backgroundColor,
        surface: probe("--pifi-surface"),
        radius: getComputedStyle(el).borderTopLeftRadius,
      };
    });
    expect(colors.card).toBe(colors.surface);
    expect(Number.parseFloat(colors.radius)).toBeGreaterThan(0);
  });

  test("a sheet spans the screen and sits on its bottom edge", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await page.getByTestId("session-controls").getByRole("button").first().tap();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(600);
    const box = (await sheet.boundingBox())!;
    const { w, h } = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    expect(box.x).toBe(0);
    expect(box.width).toBe(w);
    expect(Math.round(box.y + box.height)).toBe(h);
  });

  test("tabs keep their place", async ({ page }) => {
    await page.goto("/more");
    await page.getByRole("link", { name: /^Settings/ }).tap();
    await page.getByRole("link", { name: /^Hosts/ }).tap();
    await expect(page).toHaveURL(/\/settings\/hosts$/);
    const bar = page.getByRole("navigation", { name: "Primary" });
    await bar.getByRole("link", { name: /Sessions/ }).tap();
    await expect(page).toHaveURL(/\/code$/);
    await bar.getByRole("link", { name: "More" }).tap();
    await expect(page).toHaveURL(/\/settings\/hosts$/);
  });
});

test.describe("in the native app", () => {
  test.use({ userAgent: APP_UA });

  test("a page hides its bars and reports them to the app", async ({ page, signIn, state }) => {
    await signIn();
    await page.addInitScript(() => {
      const w = window as unknown as { __messages: unknown[]; webkit: unknown };
      w.__messages = [];
      w.webkit = {
        messageHandlers: {
          pifi: {
            postMessage: async (m: unknown) => {
              w.__messages.push(m);
              return null;
            },
          },
        },
      };
    });
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-shell", "native");
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
    await expect(page.locator("header.pifi-nav")).toHaveCount(0);
    const messages = () =>
      page.evaluate(
        () =>
          (window as unknown as { __messages: { type: string; [k: string]: unknown }[] })
            .__messages,
      );
    await expect
      .poll(async () => {
        const screen = (await messages()).filter((m) => m.type === "screen").at(-1) as
          | { chrome: { title: string; actions: { id: string; menu: unknown[] | null }[] } }
          | undefined;
        return !!screen && screen.chrome.actions.some((a) => a.id === "more" && !!a.menu);
      })
      .toBe(true);
    // Navigating to another screen asks the app to push it, and the page stays where it was.
    await page.evaluate(() => {
      window.history.pushState({}, "", "/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect
      .poll(async () => (await messages()).some((m) => m.type === "open" && m.path === "/settings"))
      .toBe(true);
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.long}$`));
  });

  test("a warm page becomes the screen it is given, without asking to push it", async ({
    page,
    signIn,
  }) => {
    await signIn();
    await page.addInitScript(() => {
      const w = window as unknown as { __messages: unknown[]; webkit: unknown };
      w.__messages = [];
      w.webkit = {
        messageHandlers: {
          pifi: {
            postMessage: async (m: unknown) => {
              w.__messages.push(m);
              return null;
            },
          },
        },
      };
    });
    await page.goto("/native/blank");
    const messages = () =>
      page.evaluate(
        () =>
          (window as unknown as { __messages: { type: string; [k: string]: unknown }[] })
            .__messages,
      );
    await expect.poll(async () => (await messages()).some((m) => m.type === "warm")).toBe(true);
    await page.evaluate(() =>
      (window as unknown as { pifiGo(path: string): void }).pifiGo("/settings"),
    );
    await expect(page).toHaveURL(/\/settings$/);
    await expect.poll(async () => (await messages()).some((m) => m.type === "screen")).toBe(true);
    expect((await messages()).some((m) => m.type === "open")).toBe(false);
  });
});
