import type { Page } from "@playwright/test";
import { launcherFixture } from "./launcher-fixture";
import { backToChat, createSession, expect, openSessionPanel, poll, test, uid } from "./support";

test.skip(({ isMobile }) => !isMobile, "Mobile coding view only");

const bottomNav = (page: Page) => page.getByRole("navigation", { name: "Primary" });

/** Simulate the on-screen keyboard by shrinking (or restoring) `visualViewport.height`. */
async function setKeyboard(page: Page, open: boolean) {
  await page.evaluate((open) => {
    const vv = window.visualViewport!;
    if (open) {
      const h = Math.round(window.innerHeight * 0.55);
      Object.defineProperty(vv, "height", { configurable: true, get: () => h });
    } else {
      delete (vv as unknown as { height?: number }).height;
    }
    vv.dispatchEvent(new Event("resize"));
  }, open);
}

/**
 * Scrollers whose overscroll can chain to what is behind them: every element that scrolls in an
 * axis (auto or scroll) must contain that axis, and the page itself must not overscroll at all.
 */
async function overscrollLeaks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of [document.documentElement, document.body]) {
      const s = getComputedStyle(el);
      if (s.overscrollBehaviorY !== "none") out.push(`${el.tagName} y=${s.overscrollBehaviorY}`);
    }
    // The page scroller pans up and down only: anything wider than it (a tab badge's sr-only
    // text that escaped its tab list) lets a phone drag the whole page sideways.
    const main = document.getElementById("main");
    if (main && main.scrollWidth > main.clientWidth) {
      out.push(`main is ${main.scrollWidth}px wide in ${main.clientWidth}px`);
    }
    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      const s = getComputedStyle(el);
      const scrolls = (v: string) => v === "auto" || v === "scroll";
      const leaksY =
        scrolls(s.overflowY) &&
        el.scrollHeight > el.clientHeight &&
        s.overscrollBehaviorY === "auto";
      const leaksX =
        scrolls(s.overflowX) && el.scrollWidth > el.clientWidth && s.overscrollBehaviorX === "auto";
      if (leaksY || leaksX) {
        const id =
          el.dataset.testid ??
          el.getAttribute("aria-label") ??
          el.className.toString().slice(0, 60);
        out.push(`${el.tagName.toLowerCase()} [${id}]${leaksY ? " y" : ""}${leaksX ? " x" : ""}`);
      }
    }
    return out;
  });
}

/** The fixture's long session's name: older than another session in the main checkout. */
const longSessionName = (state: { projectName: string }) =>
  `${state.projectName} · main · Long transcript…`;

test.describe("mobile coding view", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the chat fills the screen; Changes and Details open over it", { tag: "@smoke" }, async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const tabs = page.getByTestId("session-panel-tabs");
    await expect(tabs).toHaveCount(0);
    await expect(page.getByTestId("mobile-tabs")).toHaveCount(0);
    // No miniature desktop sidebars.
    await expect(page.getByTestId("navigator")).toHaveCount(0);
    await expect(page.getByTestId("inspector")).toHaveCount(0);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // An older session in the main checkout is named for its place and its title's first words.
    const heading = page.getByRole("heading", { name: longSessionName(state) });
    await expect(heading).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to sessions" })).toBeVisible();
    await expect(bottomNav(page)).toHaveCount(0);

    // Tapping the title shows the session facts.
    await heading.getByRole("button").tap();
    const info = page.getByRole("dialog", { name: "Session details" });
    await expect(info).toContainText("Demo project");
    await expect(info).toContainText("Manual session");
    await info.getByRole("button", { name: "Close" }).tap();
    await expect(info).toHaveCount(0);

    await openSessionPanel(page);
    await expect(tabs.getByRole("radio", { name: "Changes" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(page.getByRole("list", { name: "Changed files" })).toBeVisible();
    await expect(page.getByTestId("transcript")).toBeHidden();
    await expect(page.getByTestId("composer")).toBeHidden();

    await tabs.getByRole("radio", { name: "Details" }).click();
    const details = page.getByRole("region", { name: "Details" });
    await expect(details).toBeVisible();
    await expect(page.getByRole("list", { name: "Changed files" })).toBeHidden();
    for (const name of ["Take over", "Return to automation", "Stop"]) {
      await expect(details.getByRole("button", { name })).toHaveCount(0);
    }
    // A session started directly has no task: the section is left out, not announced as empty.
    await expect(details.getByRole("region", { name: "Task" })).toHaveCount(0);
    await expect(details.getByRole("link", { name: "Open Board" })).toHaveCount(0);

    // Back closes the panel instead of leaving the session.
    await page.goBack();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await openSessionPanel(page, "Details");
    await backToChat(page);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to sessions" })).toBeVisible();
    await expect(page.getByTestId("composer")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

  test("the header gives long titles one line and keeps navigation in More", async ({
    page,
    state,
    api,
  }, info) => {
    // A session alone in its checkout is named for the project and branch, so the branch is long.
    const branch = `mobile-header-${uid(info)}-a-deliberately-long-branch-that-must-truncate`;
    const title = `A deliberately very long mobile session title that must truncate ${uid(info)}`;
    const opened = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      branch,
      title,
    });
    const id: string = opened.session.id;
    await poll("the mobile header branch session", async () => {
      const s = await api("GET", `/api/sessions/${id}`);
      return s.workspaceId && s.runtime === "idle";
    });
    const session = await api("GET", `/api/sessions/${id}`);
    await page.goto(`/code/${id}`);
    const titleButton = page
      .getByRole("heading", { name: `${state.projectName} · ${branch}` })
      .getByRole("button");
    await expect(titleButton).toBeVisible();
    const expectSingleLineOverflow = async () => {
      // The touch target is 44 px tall even though its text takes just one line.
      await expect(titleButton).toHaveCSS("white-space", "nowrap");
      await expect(titleButton).toHaveCSS("text-overflow", "ellipsis");
      expect(await titleButton.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    };
    await expectSingleLineOverflow();
    await page.setViewportSize({ width: 360, height: 740 });
    await expectSingleLineOverflow();
    await expect(page.getByRole("button", { name: "More actions" })).toBeInViewport();
    await titleButton.tap();
    const infoSheet = page.getByRole("dialog", { name: "Session details" });
    await expect(infoSheet).toContainText(title);
    await infoSheet.getByRole("button", { name: "Close" }).tap();

    await page.getByRole("button", { name: "More actions" }).tap();
    const changes = page.getByRole("menuitem", { name: /^Changes and details/ });
    await expect(changes).toBeVisible();
    const tree = page.getByRole("menuitem", { name: "Conversation tree" });
    await expect(tree).toHaveCount(session.nativeHandle ? 1 : 0);
    if (session.nativeHandle) {
      await tree.tap();
      await expect(page.getByRole("dialog", { name: "Conversation tree" })).toBeVisible();
    }

    await page.goto(`/code/${state.sessions.long}`);
    const shortTitle = page
      .getByRole("heading", { name: longSessionName(state) })
      .getByRole("button");
    await expect(shortTitle).toHaveCSS("white-space", "nowrap");
    await expect(shortTitle).toContainText(`${state.projectName} · main`);
    await page.getByRole("button", { name: "More actions" }).tap();
    await expect(
      page.getByRole("menuitem", { name: `Changes and details (${state.changedFiles.length})` }),
    ).toBeVisible();
  });

  test("Return inserts a newline and Send sends", async ({ page, state, api }, info) => {
    const id = await createSession(api, state, `Mobile send ${uid(info)}`, "hello mobile");
    let prompts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith(`/api/sessions/${id}/prompt`)) prompts++;
    });
    await page.goto(`/code/${id}`);
    const box = page.getByLabel("Message to Pi");
    await box.tap();
    await page.keyboard.type("first line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second line");
    await expect(box).toHaveValue("first line\nsecond line");
    expect(prompts).toBe(0);

    await setKeyboard(page, true);
    const sent = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith(`/api/sessions/${id}/prompt`),
    );
    await page.getByTestId("composer").getByRole("button", { name: "Send" }).tap();
    expect((await sent).postDataJSON().text).toBe("first line\nsecond line");
    await expect(box).toHaveValue("");
    await expect(box).not.toBeFocused();
    await expect(page.getByTestId("transcript").getByText("Received: first line")).toBeVisible();
    expect(prompts).toBe(1);
  });

  test("composer grows to at most 33vh, then scrolls", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const box = page.getByLabel("Message to Pi");
    await box.fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n"));
    const m = await box.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      limit: window.innerHeight * 0.33,
    }));
    expect(m.height).toBeLessThanOrEqual(m.limit + 1);
    expect(m.height).toBeGreaterThan(m.limit * 0.8);
    expect(m.scrollHeight).toBeGreaterThan(m.clientHeight);
    // The composer stays on screen.
    await expect(
      page.getByTestId("composer").getByRole("button", { name: "Send" }),
    ).toBeInViewport();
    await box.fill("");
  });

  test("no scroller lets its overscroll reach the page or what is behind it", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // A composer long enough to scroll.
    await page
      .getByLabel("Message to Pi")
      .fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n"));
    expect(await overscrollLeaks(page)).toEqual([]);
    await page.getByLabel("Message to Pi").fill("");
    await openSessionPanel(page, "Changes");
    expect(await overscrollLeaks(page)).toEqual([]);
    await openSessionPanel(page, "Details");
    expect(await overscrollLeaks(page)).toEqual([]);
    await backToChat(page);
    for (const path of [
      "/code",
      "/board",
      "/tasks",
      "/attention",
      "/queue",
      "/automations",
      "/more",
      "/settings",
    ]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await overscrollLeaks(page), path).toEqual([]);
    }
  });

  test("full-screen diff with previous and next", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await openSessionPanel(page, "Changes");
    const list = page.getByRole("list", { name: "Changed files" });
    await expect(list.getByRole("button")).toHaveCount(state.changedFiles.length);
    await list.getByRole("button").first().tap();

    const total = state.changedFiles.length;
    const diff = page.locator("section[aria-label^='Diff of ']").first();
    await expect(diff).toBeVisible();
    await expect(diff).toContainText(`File 1 of ${total}`);
    const box = (await diff.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(Math.round(box.width)).toBe(vp.width);
    await expect(bottomNav(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Previous file" })).toBeDisabled();

    const seen = new Set<string>();
    for (let i = 1; i <= total; i++) {
      await expect(diff).toContainText(`File ${i} of ${total}`);
      seen.add((await diff.getAttribute("aria-label"))!.replace("Diff of ", ""));
      if (i < total) await page.getByRole("button", { name: "Next file" }).tap();
    }
    expect([...seen].sort()).toEqual([...state.changedFiles].sort());
    await expect(page.getByRole("button", { name: "Next file" })).toBeDisabled();
    await page.getByRole("button", { name: "Previous file" }).tap();
    await expect(diff).toContainText(`File ${total - 1} of ${total}`);

    await page.getByRole("button", { name: "Back to changed files" }).tap();
    await expect(list).toBeVisible();
    await expect(bottomNav(page)).toHaveCount(0);

    // Horizontal scrolling stays inside the code block, and a long line keeps its line numbers.
    await list.getByRole("button", { name: /src\/wide\.ts/ }).tap();
    await expect(diff).toHaveAttribute("aria-label", "Diff of src/wide.ts");
    const scroller = diff.locator(".overflow-x-auto");
    expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await diff.getByRole("button", { name: "Comment on line 2" }).tap();
    const sheet = page.getByRole("dialog", { name: "Add review comment" });
    await expect(sheet).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
    await sheet.getByRole("button", { name: "Cancel" }).tap();

    await page.getByRole("button", { name: "Back to changed files" }).tap();
    await expect(list).toBeVisible();
    await expect(bottomNav(page)).toHaveCount(0);
  });

  test("a multiselect question is answered by tapping", async ({ page, state, api }, info) => {
    const id = await createSession(
      api,
      state,
      `Toppings ${uid(info)}`,
      "ASK-TOPPINGS please",
      (s) => s.runtime === "waiting_input",
    );
    await poll("pending toppings question", async () => {
      const list: any[] = await api("GET", `/api/interactions?sessionId=${id}&state=pending`);
      return list.length > 0;
    });
    await page.goto(`/code/${id}`);
    // The question is docked above the composer, not in the transcript.
    await expect(page.getByTestId("request-dock")).toBeVisible();
    await expect(page.getByTestId("transcript").getByTestId("interaction-card")).toHaveCount(0);
    const card = page.getByTestId("interaction-card").first();
    await expect(card).toContainText("Which toppings do you want?");
    // Structured options, not "1,3".
    await expect(card.getByRole("checkbox")).toHaveCount(3);
    await expect(card.getByRole("textbox")).toHaveCount(0);
    await card.getByText("Cheese", { exact: true }).tap();
    await card.getByText("Basil", { exact: true }).tap();
    await expect(card.getByRole("checkbox", { name: /Cheese/ })).toBeChecked();
    await expect(card.getByRole("checkbox", { name: /Olives/ })).not.toBeChecked();
    await card.getByRole("button", { name: "Submit answers" }).tap();
    await expect(
      page.getByTestId("transcript").getByText(/Got your toppings\. Toppings: Cheese, Basil/),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-testid="session-status"][data-kind="answer"]')).toHaveCount(0);
  });

  test("a pending question takes the composer's room and can fill the chat", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(
      api,
      state,
      `Room ${uid(info)}`,
      "ASK-TOPPINGS please",
      (s) => s.runtime === "waiting_input",
    );
    await poll("pending toppings question", async () => {
      const list: any[] = await api("GET", `/api/interactions?sessionId=${id}&state=pending`);
      return list.length > 0;
    });
    await page.goto(`/code/${id}`);
    const dock = page.getByTestId("request-dock");
    await expect(dock).toHaveAttribute("data-size", "half");
    await expect(page.getByTestId("composer-compact")).toBeVisible();
    await expect(page.getByTestId("composer-card")).toBeHidden();

    await dock.getByRole("button", { name: "Full screen" }).tap();
    await expect(dock).toHaveAttribute("data-size", "full");
    await expect(page.getByTestId("transcript")).toBeHidden();
    await dock.getByRole("button", { name: "Exit full screen" }).tap();
    await expect(page.getByTestId("transcript")).toBeVisible();

    await dock.getByRole("button", { name: "Fold the question" }).tap();
    await expect(dock).toHaveAttribute("data-size", "peek");
    await expect(dock.getByTestId("interaction-card")).toBeHidden();
    await dock.getByRole("button", { name: "Show the question" }).tap();
    await expect(dock).toHaveAttribute("data-size", "half");

    await page.getByTestId("composer-compact").getByRole("button", { name: "Message Pi" }).tap();
    await expect(page.getByLabel("Message to Pi")).toBeFocused();
    await expect(page.getByTestId("composer-card")).toBeVisible();

    // A full dock above an open composer never squeezes the composer.
    await page.getByLabel("Message to Pi").fill("Test");
    await page.getByLabel("Message to Pi").blur();
    await dock.getByRole("button", { name: "Full screen" }).tap();
    await expect(dock).toHaveAttribute("data-size", "full");
    const card = page.getByTestId("composer-card");
    await expect(card).toBeVisible();
    expect(await card.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const box = (await page.getByLabel("Message to Pi").boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(20);
  });

  test("A tool call opens its detail in a sheet", async ({ page, state, api }, info) => {
    const id = await createSession(
      api,
      state,
      `Mobile tool rows ${uid(info)}`,
      "TOOL-ROWS check",
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    await page.goto(`/code/${id}`);
    const work = page.getByTestId("transcript").getByTestId("work-row").first();
    await work.locator("> summary").tap();
    const row = work.getByTestId("tool-row").first();
    await expect(row).toContainText("echo tool-rows-out; exit 3");
    await row.getByRole("button").first().tap();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("$ echo tool-rows-out; exit 3");
    await expect(sheet.locator("pre").filter({ hasText: /^tool-rows-out/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).tap();
    await expect(sheet).toHaveCount(0);

    const changeOutput = async (name: string) => {
      await page.getByRole("button", { name: "More actions" }).tap();
      await page.getByRole("menuitem", { name, exact: true }).tap();
    };
    await work.locator("> summary").tap();
    await changeOutput("Expand output");
    const inline = page.getByTestId("transcript").getByTestId("tool-row").first();
    await expect(work).toHaveCount(0);
    await expect(inline.locator("pre").filter({ hasText: /^tool-rows-out/ })).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await inline.getByRole("button").first().tap();
    await expect(inline.locator("pre")).toHaveCount(0);
    await changeOutput("Collapse output");
    await expect(work.locator("> summary")).toBeVisible();
    await expect(work).not.toHaveAttribute("open", "");
  });

  test("phone density tightens folded activity but not the composer", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const work = page
      .getByTestId("transcript")
      .getByTestId("work-row")
      .first()
      .locator("> summary");
    const add = page.getByTestId("composer").getByRole("button", { name: "Add", exact: true });
    const sizes = [
      ["compact", "32px"],
      ["standard", "38px"],
      ["comfortable", "44px"],
    ] as const;
    await expect(work).toBeVisible();
    for (const [density, height] of sizes) {
      await page
        .locator("html")
        .evaluate((el, value) => el.setAttribute("data-density", value), density);
      await expect(work).toHaveCSS("min-height", height);
      await expect(add).toHaveCSS("min-height", "44px");
    }
  });

  test("bottom nav hides while composing with the keyboard", async ({ page, state }) => {
    // Any text field: the visual viewport shrinking under focus hides the nav.
    await page.goto("/tasks");
    await expect(bottomNav(page)).toBeVisible();
    await page.getByRole("button", { name: "Show search" }).tap();
    const search = page.getByPlaceholder("Search tasks");
    await search.focus();
    await expect(bottomNav(page)).toBeVisible();
    await setKeyboard(page, true);
    await expect(bottomNav(page)).toHaveCount(0);
    await setKeyboard(page, false);
    await expect(bottomNav(page)).toBeVisible();
    await setKeyboard(page, true);
    await expect(bottomNav(page)).toHaveCount(0);
    await search.blur();
    await setKeyboard(page, false);
    await expect(bottomNav(page)).toBeVisible();

    // The composer: hidden while composing; the header Back link keeps navigation reachable.
    await page.goto(`/code/${state.sessions.long}`);
    await expect(bottomNav(page)).toHaveCount(0);
    await page.getByLabel("Message to Pi").focus();
    await setKeyboard(page, true);
    await expect(bottomNav(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to sessions" })).toBeVisible();
    await expect(
      page.getByTestId("composer").getByRole("button", { name: "Send" }),
    ).toBeInViewport();
    await page.getByLabel("Message to Pi").blur();
    await setKeyboard(page, false);
    await expect(bottomNav(page)).toHaveCount(0);
    await page.getByRole("link", { name: "Back to sessions" }).tap();
    await expect(bottomNav(page)).toBeVisible();
  });

  test("archived session can be unarchived from the menu", async ({ page, state, api }, info) => {
    const id = await createSession(api, state, `Mobile archived ${uid(info)}`, "hello");
    await page.goto(`/code/${id}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await api("POST", `/api/sessions/${id}/archive`);
    // An archived session is not in the snapshot, but its URL still opens after a reload.
    await page.reload();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await page.getByRole("button", { name: "More actions" }).tap();
    await page.getByRole("menuitem", { name: "Unarchive" }).tap();
    await expect(page.getByText("Session unarchived.")).toBeVisible();
  });

  test("Review changes on the task opens the Changes segment", async ({ page, state }) => {
    await page.goto(`/tasks/${state.tasks.review}`);
    await expect(page.getByTestId("task-page")).toBeVisible();
    await page.getByRole("link", { name: "Review changes" }).first().tap();
    await expect(page).toHaveURL(new RegExp(`/code/${state.reviewSessionId}\\?tab=changes`));
    await expect(
      page.getByTestId("session-panel-tabs").getByRole("radio", { name: "Changes" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("region", { name: "Changes" })).toBeVisible();
    // The link opened the panel: Back to chat stays in the session.
    await backToChat(page);
    await expect(page).toHaveURL(new RegExp(`/code/${state.reviewSessionId}$`));
    await expect(page.getByTestId("transcript")).toBeVisible();
  });

  test("model and effort controls are thumb-sized and stay on screen", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(api, state, `Mobile effort ${uid(info)}`, "hello there");
    await page.goto(`/code/${id}`);
    const controls = page.getByTestId("session-controls");
    const noOverflow = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    const model = controls.getByRole("button", { name: /^Model: Mock 1/ });
    expect((await model.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noOverflow();
    await model.tap();
    const sheet = page.getByRole("dialog", { name: "Model & effort" });
    await expect(sheet).toBeVisible();
    const box = (await sheet.boundingBox())!;
    const vw = await page.evaluate(() => window.innerWidth);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vw);
    await noOverflow();
    await sheet.getByRole("button", { name: /Mock 2/ }).tap();
    await expect(sheet).toHaveCount(0);
    const updatedModel = controls.getByRole("button", { name: /^Model: Mock 2/ });
    await updatedModel.tap();
    const effortSheet = page.getByRole("dialog", { name: "Model & effort" });
    await expect(effortSheet).toBeVisible();
    const sent = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith(`/api/sessions/${id}/thinking`),
    );
    await effortSheet.getByRole("slider", { name: "Effort" }).evaluate((el: HTMLInputElement) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(el, "4");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.getByTestId("transcript").tap({ position: { x: 5, y: 5 } });
    await expect(sheet).toHaveCount(0);
    expect((await sent).postDataJSON().level).toBe("high");
    await noOverflow();

    // The context ring is thumb-sized and opens the usage panel.
    const context = page.getByTestId("composer").getByRole("button", { name: /^Context/ });
    expect((await context.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await context.tap();
    await expect(page.getByRole("dialog", { name: "Context" })).toBeVisible();
  });

  test("Back from a deep-linked session replaces history instead of looping", async ({
    page,
    state,
  }) => {
    await page.goto("/attention");
    await expect(page.locator("#main")).toBeVisible();
    await page.goto(`/code/${state.sessions.long}`);
    await page.getByRole("link", { name: "Back to sessions" }).tap();
    await expect(page).toHaveURL(/\/code$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/attention$/);
  });

  test("Back from a session opened from the navigator pops history", async ({ page }) => {
    await page.goto("/code");
    await page.getByTestId("session-row").first().tap();
    await expect(page).toHaveURL(/\/code\/[^/]+$/);
    await page.getByRole("link", { name: "Back to sessions" }).tap();
    await expect(page).toHaveURL(/\/code$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/code\//);
  });

  test("the session header adds the top safe-area inset", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const top = page.locator("header").first().locator("..");
    await expect(top).toBeVisible();
    await page.evaluate(() => document.documentElement.style.setProperty("--safe-top", "20px"));
    // The inset sits on a wrapper with no padding utility, so it is not lost to the header's py-1.
    await expect(top).toHaveCSS("padding-top", "20px");
  });

  test("installed session header reserves its measured height and safe inset", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--safe-top", "20px");
      // Chromium cannot satisfy the iOS supports guard. Apply its actual guarded rules instead.
      for (const sheet of Array.from(document.styleSheets)) {
        for (const rule of Array.from(sheet.cssRules)) {
          if (!(rule instanceof CSSSupportsRule) || !rule.cssText.includes(".pifi-session-header"))
            continue;
          const media = Array.from(rule.cssRules).find(
            (r) => r instanceof CSSMediaRule,
          ) as CSSMediaRule;
          const style = document.createElement("style");
          style.textContent = Array.from(media.cssRules, (r) => r.cssText).join("\n");
          document.head.append(style);
          return;
        }
      }
      throw new Error("Installed session header rules not found");
    });
    const header = page.getByTestId("mobile-header-shell");
    const spacer = page.locator(".pifi-session-header-spacer");
    await expect(header).toHaveCSS("position", "fixed");
    await expect(header).toHaveCSS("padding-top", "20px");
    await expect(page.locator(".pifi-edge-strip")).toBeHidden();
    await expect
      .poll(async () => (await spacer.boundingBox())?.height)
      .toBe((await header.boundingBox())!.height);
    const geometry = await header.evaluate((el) => {
      const css = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const child = el.querySelector("header")!.getBoundingClientRect();
      return {
        top: box.top,
        width: box.width,
        inset: child.top - box.top,
        background: css.backgroundColor,
        filter: css.backdropFilter,
        transform: css.transform,
      };
    });
    expect(geometry.top).toBe(0);
    expect(geometry.width).toBe(page.viewportSize()!.width);
    expect(geometry.inset).toBe(20);
    expect(geometry.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(geometry.filter).toBe("none");
    expect(geometry.transform).toBe("none");
    expect((await page.getByTestId("transcript").boundingBox())!.y).toBeGreaterThanOrEqual(
      (await header.boundingBox())!.height,
    );
    await expect(page.getByRole("button", { name: "More actions" })).toBeInViewport();
    await openSessionPanel(page);
    await expect(page.getByRole("radio", { name: "Changes" })).toBeVisible();
  });

  test("issue browsing in the launcher never starts work", async ({ page, state }) => {
    const fixture = await launcherFixture(page, state.projectId);
    await page.goto("/code");
    await page.getByTestId("new-session").tap();
    const sheet = page.getByRole("dialog", { name: "New session" });
    await sheet.getByRole("button", { name: "From an issue" }).tap();
    await sheet.getByLabel("Search tracked issues").fill("Launcher fixture");
    await sheet.getByLabel("Search tracked issues").press("Enter");
    expect(fixture.counts()).toEqual({ descriptions: 0, mutations: 0 });
    await sheet.getByRole("button", { name: /#1 Launcher fixture 1/ }).tap();
    await expect(sheet.getByText("Fixture description")).toBeVisible();
    await sheet.getByRole("button", { name: "Back to issues" }).tap();
    await sheet.getByLabel("Search tracked issues").press("Enter");
    expect(fixture.counts().mutations).toBe(0);
    await sheet.getByRole("button", { name: /#2 Launcher fixture 2/ }).tap();
    await expect(sheet.getByRole("heading", { name: "Launcher fixture 2" })).toBeVisible();
    expect(fixture.counts()).toEqual({ descriptions: 2, mutations: 0 });
    await sheet.getByRole("button", { name: "Cancel" }).tap();
    expect(fixture.counts().mutations).toBe(0);
  });

  test("launcher searches loaded repository issues without hiding pagination", async ({
    page,
    state,
    api,
  }) => {
    const session = await api("GET", `/api/sessions/${state.sessions.long}`);
    const fixture = await launcherFixture(page, state.projectId, { session });
    await page.goto("/code");
    await page.getByTestId("new-session").tap();
    const sheet = page.getByRole("dialog", { name: "New session" });
    await expect(sheet.getByLabel("What should Pi do?")).toBeVisible();
    await sheet.getByRole("button", { name: "From an issue" }).tap();
    await expect(sheet.getByText(/Tracked work across repositories/)).toBeVisible();
    expect(fixture.repoReads).toEqual([]);
    await sheet.getByLabel("Repository", { exact: true }).selectOption(state.projectId);
    await expect(sheet.getByText("Open issues in fixture/repo")).toBeVisible();
    await sheet.getByRole("combobox", { name: "Show" }).selectOption({ label: "All open issues" });
    await sheet.getByLabel("Search repository issues").fill("#17");
    await expect(sheet.getByText(/Searching loaded issues/)).toBeVisible();
    await expect(sheet.getByText("No matches in loaded issues")).toBeVisible();
    await sheet.getByRole("button", { name: "Load more" }).tap();
    await sheet.getByRole("button", { name: /#17 Unassigned repository-only fix/ }).tap();
    await expect(sheet.getByText("Repository description 17")).toBeVisible();
    await expect(sheet.getByRole("article").getByText("Unassigned", { exact: true })).toBeVisible();
    expect(fixture.repoReads).toEqual([null, "second-page"]);
    expect(fixture.repoDescriptions).toEqual([17]);
    expect(fixture.repoStarts).toEqual([]);
    expect(fixture.counts().mutations).toBe(0);
    await sheet.getByRole("button", { name: "Cancel" }).tap();
    await expect(sheet).toHaveCount(0);
  });

  test("New session is one full-height sheet", async ({ page }, info) => {
    await page.goto("/code");
    await page.getByTestId("new-session").tap();
    const sheet = page.getByRole("dialog", { name: "New session" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/Step \d of/)).toHaveCount(0);
    expect(Math.round((await sheet.boundingBox())!.height)).toBe(page.viewportSize()!.height);
    const text = `Mobile hello ${uid(info)}`;
    await sheet.getByLabel("What should Pi do?").fill(text);
    await sheet.getByTestId("another-session").check();
    await sheet.getByRole("button", { name: "Start session" }).tap();
    await expect(page).toHaveURL(/\/code\/ses_/);
  });
});
