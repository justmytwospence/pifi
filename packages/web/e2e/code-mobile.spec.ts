import type { Locator, Page, TestInfo } from "@playwright/test";
import { launcherFixture } from "./launcher-fixture";
import type { E2EState } from "./state";
import { backToChat, createSession, expect, poll, test, uid } from "./support";

test.skip(({ isMobile }) => !isMobile, "Mobile coding view only");

const bottomNav = (page: Page) => page.getByRole("navigation", { name: "Primary" });

/** The session bar's Changes: a page over the chat. */
async function openChanges(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: /^Changes\b/ }).tap();
  const view = page.getByTestId("inspector");
  await expect(view).toHaveAttribute("data-view", "changes");
  return view;
}

/** One of the session's views or actions, from the bar's Tools list. */
async function openTool(page: Page, name: string): Promise<Locator> {
  await page.getByRole("button", { name: "Tools", exact: true }).tap();
  await page
    .getByTestId("tools")
    .getByRole("button", { name: new RegExp(`^${name}\\b`) })
    .tap();
  return page.getByTestId("inspector");
}

/** Back one page: to what this view was opened from. */
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true }).tap();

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

/**
 * A prompt whose one command succeeds, so the finished turn folds into a work row. TOOL-ROWS fails
 * and LONG-TRANSCRIPT's call has an adapter's card: neither is ever folded.
 */
const foldedRun = (state: E2EState, info: TestInfo) =>
  `PHASE3-WRITE:${Buffer.from(`${state.root}/run-${uid(info)}.txt`).toString("base64url")}`;

test.describe("mobile coding view", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("the chat fills the screen; Changes and Details open over it", { tag: "@smoke" }, async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    // No miniature desktop sidebars (the list stays mounted, hidden, under the session).
    await expect(page.getByTestId("navigator")).toBeHidden();
    await expect(page.getByTestId("inspector")).toHaveCount(0);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // The bar has the title, then its state, repository, branch and host once.
    const heading = page.getByRole("heading", { name: "Long transcript session" });
    await expect(heading).toBeVisible();
    await expect(page.getByTestId("session-meta")).toContainText(
      `${state.projectName} · main · ${state.hostName}`,
    );
    await expect(page.getByRole("link", { name: "Back to sessions" })).toBeVisible();
    await expect(bottomNav(page)).toHaveCount(0);

    // Tapping the title shows the session facts: Details.
    await heading.getByRole("button").tap();
    const facts = page.getByTestId("inspector");
    await expect(facts).toContainText("Demo project");
    await expect(facts).toContainText("Manual session");
    await backToChat(page);
    await expect(page.getByTestId("transcript")).toBeVisible();

    await openChanges(page);
    await expect(page.getByRole("heading", { name: "Changes", exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "Changed files" })).toBeVisible();
    await expect(page.getByTestId("transcript")).toBeHidden();
    await expect(page.getByTestId("composer")).toBeHidden();
    await backToChat(page);

    const details = await openTool(page, "Details");
    await expect(details).toHaveAttribute("data-view", "task");
    await expect(page.getByRole("list", { name: "Changed files" })).toBeHidden();
    for (const name of ["Take over", "Return to automation", "Stop"]) {
      await expect(details.getByRole("button", { name })).toHaveCount(0);
    }
    // A session started directly has no task: the section is left out, not announced as empty.
    await expect(details.getByRole("region", { name: "Task" })).toHaveCount(0);
    await expect(details.getByRole("link", { name: "Open Board" })).toHaveCount(0);

    // Back goes up a page at a time, to the list it came from and then to the chat, instead of
    // leaving the session: the system's Back and the bar's alike.
    await page.goBack();
    await expect(page.getByTestId("tools")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await openTool(page, "Details");
    await back(page);
    await expect(page.getByTestId("tools")).toBeVisible();
    await backToChat(page);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to sessions" })).toBeVisible();
    await expect(page.getByTestId("composer")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });

  test("the header gives long titles one line and keeps its three actions on screen", async ({
    page,
    state,
    api,
  }, info) => {
    const branch = `mobile-header-${uid(info)}-a-deliberately-long-branch-that-must-truncate`;
    const title = `A deliberately very long mobile session title that must truncate ${uid(info)}`;
    const opened = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      hostId: state.hostId,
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
    const titleButton = page.getByRole("heading", { name: title }).getByRole("button");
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
    for (const name of [/^Changes\b/, /^Tools$/, /^Session menu$/]) {
      const action = page.getByRole("button", { name });
      await expect(action).toBeInViewport({ ratio: 1 });
      const box = (await action.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
    }
    await titleButton.tap();
    await expect(page.getByTestId("inspector")).toHaveAttribute("data-view", "task");
    await backToChat(page);

    await page.getByRole("button", { name: "Session menu" }).tap();
    await expect(page.getByRole("menuitem", { name: "Share link" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Tools", exact: true }).tap();
    const tree = page.getByTestId("tools").getByRole("button", { name: /^Conversation tree\b/ });
    await expect(tree).toHaveCount(session.nativeHandle ? 1 : 0);
    if (session.nativeHandle) {
      await tree.tap();
      await expect(page.getByRole("dialog", { name: "Conversation tree" })).toBeVisible();
    }

    await page.goto(`/code/${state.sessions.long}`);
    const shortTitle = page
      .getByRole("heading", { name: "Long transcript session" })
      .getByRole("button");
    await expect(shortTitle).toHaveCSS("white-space", "nowrap");
    await expect(
      page.getByRole("button", { name: `Changes, ${state.changedFiles.length} files` }),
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
    await openChanges(page);
    expect(await overscrollLeaks(page)).toEqual([]);
    await backToChat(page);
    await page.getByRole("button", { name: "Tools", exact: true }).tap();
    await expect(page.getByTestId("tools")).toBeVisible();
    expect(await overscrollLeaks(page)).toEqual([]);
    await page
      .getByTestId("tools")
      .getByRole("button", { name: /^Details\b/ })
      .tap();
    expect(await overscrollLeaks(page)).toEqual([]);
    for (const path of [
      "/code",
      "/projects",
      `/projects/${state.projectId}`,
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
    await openChanges(page);
    const list = page.getByRole("list", { name: "Changed files" });
    await expect(list.getByRole("button")).toHaveCount(state.changedFiles.length);
    await list.getByRole("button").first().tap();

    const total = state.changedFiles.length;
    const viewer = page.getByTestId("document-view");
    const diff = viewer.getByRole("region", { name: /^Diff of / });
    await expect(diff).toBeVisible();
    await expect(viewer).toContainText(`File 1 of ${total}`);
    const box = (await viewer.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(Math.round(box.width)).toBe(vp.width);
    await expect(bottomNav(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Previous file" })).toBeDisabled();

    const seen = new Set<string>();
    for (let i = 1; i <= total; i++) {
      await expect(viewer).toContainText(`File ${i} of ${total}`);
      seen.add((await diff.getAttribute("aria-label"))!.replace("Diff of ", ""));
      if (i < total) await page.getByRole("button", { name: "Next file" }).tap();
    }
    expect([...seen].sort()).toEqual([...state.changedFiles].sort());
    await expect(page.getByRole("button", { name: "Next file" })).toBeDisabled();
    await page.getByRole("button", { name: "Previous file" }).tap();
    await expect(viewer).toContainText(`File ${total - 1} of ${total}`);

    await back(page);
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

    // The system's Back is the same step, and one more is the chat.
    await page.goBack();
    await expect(list).toBeVisible();
    await expect(bottomNav(page)).toHaveCount(0);
    await page.goBack();
    await expect(page.getByTestId("transcript")).toBeVisible();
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
    // The question is docked in the composer's place, not in the transcript.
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

  test("a pending question takes the composer's place, and a long one the chat's", async ({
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
    const question = dock.getByTestId("interaction-card");
    const composer = page.getByTestId("composer-card");
    const message = page.getByLabel("Message to Pi");
    await expect(dock).toHaveAttribute("data-state", "inline");
    await expect(composer).toBeHidden();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(question.getByRole("button", { name: "Submit answers" })).toBeInViewport();
    await question.getByText("Cheese", { exact: true }).tap();

    // Minimized: one strip with its title and Respond, and the whole composer under it.
    await dock.getByRole("button", { name: "View conversation" }).tap();
    await expect(dock).toHaveAttribute("data-state", "minimized");
    await expect(dock).toContainText("Which toppings do you want?");
    await expect(question).toHaveCount(0);
    await expect(composer).toBeVisible();
    await message.fill("Test");
    expect(await composer.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(
      1,
    );
    expect((await message.boundingBox())!.height).toBeGreaterThanOrEqual(20);
    await message.blur();

    // Back to the question: the choice and the message are both as they were left.
    await dock.getByRole("button", { name: "Respond" }).tap();
    await expect(question.getByRole("checkbox", { name: /Cheese/ })).toBeChecked();
    await dock.getByRole("button", { name: "View conversation" }).tap();
    await expect(message).toHaveValue("Test");
    await message.fill("");

    // A request that asks for the full reader takes the transcript's place too, its actions on
    // screen. The fixtures' questions are short, so the client is told this one is not: in a whole
    // snapshot, since a reload resumes from its offline cache and is not sent the question again.
    await page.routeWebSocket("**/ws/client", (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const frame = JSON.parse(String(message));
        if (frame.type === "hello") frame.cursor = null;
        server.send(JSON.stringify(frame));
      });
      server.onMessage((frame) =>
        ws.send(
          JSON.stringify(
            JSON.parse(String(frame), (_key, value) =>
              value && typeof value === "object" && value.sessionId === id && value.presentation
                ? { ...value, display: "full" }
                : value,
            ),
          ),
        ),
      );
    });
    await page.reload();
    await expect(dock).toHaveAttribute("data-state", "full");
    await expect(page.getByTestId("transcript")).toBeHidden();
    await expect(question.getByRole("button", { name: "Submit answers" })).toBeInViewport();
    await dock.getByRole("button", { name: "View conversation" }).tap();
    await expect(page.getByTestId("transcript")).toBeVisible();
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
    const transcript = page.getByTestId("transcript");
    // The call failed, so its line is in the conversation itself, not in a fold.
    const row = transcript.getByTestId("tool-row").first();
    await expect(row).toContainText("echo tool-rows-out; exit 3");
    await expect(row).toContainText("failed");
    await expect(transcript.getByTestId("work-row")).toHaveCount(0);
    await row.getByRole("button").first().tap();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("$ echo tool-rows-out; exit 3");
    await expect(sheet.locator("pre").filter({ hasText: /^tool-rows-out/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).tap();
    await expect(sheet).toHaveCount(0);

    // A turn whose calls all succeeded folds, and folds again after its output was expanded.
    await api("POST", `/api/sessions/${id}/prompt`, { text: foldedRun(state, info) });
    const work = transcript.getByTestId("work-row");
    await expect(work.locator("> summary")).toContainText(/^Worked.*ran 1 command/);
    const changeOutput = async (name: string) => {
      await page.getByRole("button", { name: "Session menu" }).tap();
      await page.getByRole("menuitem", { name, exact: true }).tap();
    };
    await work.locator("> summary").tap();
    await expect(work.getByTestId("tool-row")).toBeVisible();
    await changeOutput("Expand output");
    await expect(work).toHaveCount(0);
    await expect(transcript.getByTestId("tool-row")).toHaveCount(2);
    await expect(row.locator("pre").filter({ hasText: /^tool-rows-out/ })).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await row.getByRole("button").first().tap();
    await expect(row.locator("pre")).toHaveCount(0);
    await changeOutput("Collapse output");
    await expect(work.locator("> summary")).toBeVisible();
    await expect(work).not.toHaveAttribute("open", "");
    await expect(row.locator("pre")).toHaveCount(0);
  });

  test("phone density tightens folded activity but not the composer", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(
      api,
      state,
      `Mobile density ${uid(info)}`,
      foldedRun(state, info),
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    await page.goto(`/code/${id}`);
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
    await page.getByRole("button", { name: "Session menu" }).tap();
    await page.getByRole("menuitem", { name: "Unarchive" }).tap();
    await expect(page.getByText("Session unarchived.")).toBeVisible();
  });

  test("Review changes on the task opens Changes", async ({ page, state }) => {
    await page.goto(`/tasks/${state.tasks.review}`);
    await expect(page.getByTestId("task-page")).toBeVisible();
    await page.getByRole("link", { name: "Review changes" }).first().tap();
    await expect(page).toHaveURL(new RegExp(`/code/${state.reviewSessionId}\\?tab=changes`));
    await expect(page.getByTestId("inspector")).toHaveAttribute("data-view", "changes");
    await expect(page.getByRole("heading", { name: "Changes", exact: true })).toBeVisible();
    // The link opened the page: Back to chat stays in the session.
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
    await page
      .getByTestId("composer")
      .getByRole("button", { name: /^Activity/ })
      .tap();
    const controls = page.getByTestId("session-controls");
    const noOverflow = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    const model = controls.getByRole("button", { name: /^Model: Mock 1/ });
    expect((await model.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await noOverflow();
    await model.tap();
    // Mock 1 has no effort levels, so its sheet is the model list alone.
    const sheet = page.getByRole("dialog", { name: "Model", exact: true });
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
    // Outside the sheet: its backdrop, over the transcript.
    await page.touchscreen.tap(5, 5);
    await expect(effortSheet).toHaveCount(0);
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
    const top = page.locator("header.pifi-nav").filter({ visible: true });
    await expect(top).toBeVisible();
    await page.evaluate(() => document.documentElement.style.setProperty("--safe-top", "20px"));
    // The nav bar takes the inset itself, above its row.
    await expect(top).toHaveCSS("padding-top", "20px");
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

  test("New session is one full-height sheet", async ({ page, state }, info) => {
    await page.goto("/code");
    await page.getByTestId("new-session").tap();
    const sheet = page.getByRole("dialog", { name: "New session" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/Step \d of/)).toHaveCount(0);
    // A large sheet: it leaves only a sliver of the screen behind it.
    expect(Math.round((await sheet.boundingBox())!.height)).toBeGreaterThanOrEqual(
      page.viewportSize()!.height - 64,
    );
    const text = `Mobile hello ${uid(info)}`;
    await sheet.getByLabel("Workspace").selectOption(state.pty.release.workspaceId);
    await sheet.getByLabel("What should Pi do?").fill(text);
    await sheet.getByTestId("another-session").check();
    await sheet.getByRole("button", { name: "Start session" }).tap();
    await expect(page).toHaveURL(/\/code\/ses_/);
  });
});
