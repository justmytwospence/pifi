import { createSession, expect, isMobile, test, uid } from "./support";

test.describe("Vim-style app navigation", () => {
  test("? opens help; disabling plain keys retains Escape and palette modifiers", async ({
    page,
    signIn,
  }) => {
    await signIn();
    await page.goto("/tasks");
    await expect(page.locator("[data-keyboard-default]:visible").first()).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("?");
    const guide = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(guide).toBeVisible();
    await expect(guide.getByRole("checkbox", { name: "Vim-style navigation" })).toBeChecked();
    await guide.getByRole("checkbox", { name: "Vim-style navigation" }).uncheck();
    await page.keyboard.press("Escape");
    await expect(guide).toHaveCount(0);
    await page.keyboard.press("g");
    await page.keyboard.press("c");
    await expect(page).toHaveURL(/\/tasks$/);
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await palette.getByRole("combobox", { name: "Search" }).fill("jk?/g");
    await expect(palette.getByRole("combobox", { name: "Search" })).toHaveValue("jk?/g");
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
  });

  test("route sequences, search and Code focus do not type into fields", async ({
    page,
    signIn,
    state,
  }, info) => {
    await signIn();
    await page.goto("/tasks");
    await expect(page.locator("[data-keyboard-default]:visible").first()).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("g");
    await page.keyboard.press("c");
    await expect(page).toHaveURL(/\/code$/);
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.locator("[data-keyboard-composer]:visible").first()).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("i");
    const composer = page.locator("[data-keyboard-composer]:visible").first();
    await expect(composer).toBeFocused();
    await composer.fill("jk?/g");
    await expect(composer).toHaveValue("jk?/g");
    await page.keyboard.press("Escape");
    await expect(composer).toHaveValue("jk?/g");
    await page.locator("main").focus();
    await page.keyboard.press("g");
    await page.keyboard.press("b");
    await expect(page).toHaveURL(/\/board$/);
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Board", exact: true }),
    ).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page).toHaveURL(/\/tasks$/);
    await page.goto("/tasks");
    if (!isMobile(info))
      await expect(page.locator("[data-keyboard-search]:visible").first()).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("/");
    if (isMobile(info)) {
      await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    } else {
      await expect(page.locator("[data-keyboard-search]:visible").first()).toBeFocused();
    }
  });

  test("Board item navigation focuses primary controls without activating them", async ({
    page,
    signIn,
    state,
  }, info) => {
    test.skip(isMobile(info), "Desktop Board has column scope markers");
    await signIn();
    await page.goto("/tasks");
    const primary = page.locator(`[data-card-open="${state.tasks.backlog}"]`);
    await expect(primary).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("j");
    const focused = page.locator("[data-keyboard-column] [data-keyboard-item]:focus");
    await expect(focused).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("Enter on a session row opens the session in its prompt", async ({
    page,
    signIn,
    state,
  }, info) => {
    test.skip(isMobile(info), "The phone list has no composer beside it");
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    const row = page.locator(`[data-keyboard-opens-composer="${state.sessions.question}"]`);
    await expect(row).toBeVisible();
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.question}`));
    const composer = page.locator(`[data-keyboard-composer="${state.sessions.question}"]`);
    await expect(composer).toBeFocused();
    await page.keyboard.type("jk");
    await expect(composer).toHaveValue("jk");
  });

  test("Ctrl+J and Ctrl+K walk the sidebar and land in the prompt box", async ({
    page,
    signIn,
    state,
  }, info) => {
    test.skip(isMobile(info), "The phone list has no sidebar");
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.locator("[data-keyboard-composer]:visible").first()).toBeVisible();
    await page.locator("[data-keyboard-composer]:visible").first().focus();
    await page.keyboard.press("Control+j");
    await expect(page).not.toHaveURL(new RegExp(`/code/${state.sessions.long}`));
    const id = decodeURIComponent(page.url().split("/code/")[1]!.split("?")[0]!);
    await expect(page.locator(`[data-keyboard-composer="${id}"]`)).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.long}`));
    await expect(page.locator(`[data-keyboard-composer="${state.sessions.long}"]`)).toBeFocused();
  });

  test("Ctrl+Enter goes to the session that needs input first", async ({
    page,
    signIn,
    state,
  }, info) => {
    test.skip(isMobile(info), "The phone list has no composer beside it");
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    await page.locator("[data-keyboard-composer]:visible").first().focus();
    await page.keyboard.press("Control+Enter");
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.question}`));
  });

  test("Alt+2 opens the second sidebar row", async ({ page, signIn, state }, info) => {
    test.skip(isMobile(info), "The phone list has no sidebar");
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    const rows = page.locator("[data-keyboard-opens-composer]");
    await expect(rows.nth(1)).toBeVisible();
    const second = await rows.nth(1).getAttribute("data-keyboard-opens-composer");
    await page.locator("main").focus();
    await page.keyboard.press("Alt+2");
    await expect(page).toHaveURL(new RegExp(`/code/${second}`));
  });

  test("Space opens the leader menu; g b goes to the Board; Escape closes it", async ({
    page,
    signIn,
  }) => {
    await signIn();
    await page.goto("/tasks");
    await expect(page.locator("[data-keyboard-default]:visible").first()).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("Space");
    const menu = page.getByRole("dialog", { name: "Leader keys" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("g");
    await page.keyboard.press("b");
    await expect(page).toHaveURL(/\/board$/);
    await expect(menu).toHaveCount(0);
    await page.locator("main").focus();
    await page.keyboard.press("Space");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });

  test("f shows hints and typing one clicks it", async ({ page, signIn }, info) => {
    test.skip(isMobile(info), "Desktop Board header");
    await signIn();
    await page.goto("/tasks");
    const newTask = page.getByRole("button", { name: "New task" }).first();
    await expect(newTask).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("f");
    await expect(page.getByTestId("hints")).toBeVisible();
    const box = await newTask.boundingBox();
    const label = await page.evaluate((b) => {
      const hit = [...document.querySelectorAll<HTMLElement>("[data-hint]")].find(
        (h) =>
          Math.abs(h.getBoundingClientRect().left - (b?.x ?? -99)) < 3 &&
          Math.abs(h.getBoundingClientRect().top - (b?.y ?? -99)) < 3,
      );
      return hit?.dataset.hint ?? null;
    }, box);
    expect(label).not.toBeNull();
    await page.keyboard.type(label!);
    await expect(page.getByTestId("hints")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("d d archives the open session and u reopens it", async ({
    page,
    signIn,
    api,
    state,
  }, info) => {
    test.skip(isMobile(info), "The phone list has no composer beside it");
    const id = await createSession(api, state, `Keys ${uid(info)}`, "Ready for keys");
    await signIn();
    await page.goto(`/code/${id}`);
    await expect(page.locator(`[data-keyboard-composer="${id}"]`)).toBeVisible();
    await page.locator("main").focus();
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await expect(page.getByText("Archived", { exact: false }).first()).toBeVisible();
    await expect(page).not.toHaveURL(new RegExp(`/code/${id}`));
    await page.locator("main").focus();
    await page.keyboard.press("u");
    await expect(page).toHaveURL(new RegExp(`/code/${id}`));
  });

  test("j moves a cursor through the transcript and y y copies it", async ({
    page,
    signIn,
    state,
    context,
  }, info) => {
    test.skip(isMobile(info), "Desktop transcript");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    const transcript = page.getByTestId("transcript");
    await expect(transcript).toBeVisible();
    await transcript.focus();
    await page.keyboard.press("j");
    await expect(page.locator("[data-transcript-entry]:focus")).toHaveCount(1);
    await page.keyboard.press("y");
    await page.keyboard.press("y");
    await expect(page.getByText("Message copied")).toBeVisible();
  });

  test("the Queue sort keeps the open session on top as Ctrl+Enter cycles", async ({
    page,
    signIn,
    state,
  }, info) => {
    test.skip(isMobile(info), "The phone list has no sidebar");
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    await page.getByRole("button", { name: "View options" }).first().click();
    await page.getByRole("menuitemradio", { name: /Queue/ }).click();
    const rows = page.locator("[data-keyboard-opens-composer]");
    await expect(rows.first()).toHaveAttribute("data-keyboard-opens-composer", state.sessions.long);
    await page.locator("[data-keyboard-composer]:visible").first().focus();
    await page.keyboard.press("Control+Enter");
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.question}`));
    await expect(rows.first()).toHaveAttribute(
      "data-keyboard-opens-composer",
      state.sessions.question,
    );
  });
});
