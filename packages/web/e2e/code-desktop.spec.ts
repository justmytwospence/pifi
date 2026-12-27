import type { Locator, Page, Request, TestInfo } from "@playwright/test";
import { launcherFixture } from "./launcher-fixture";
import type { E2EState } from "./state";
import { type Api, createSession, expect, poll, test, uid, viewportOf } from "./support";

test.skip(({ isMobile }) => isMobile, "Desktop and compact coding view only");

/** Collect POST /api/sessions/:id/prompt requests made by the page. */
function promptRequests(page: Page, sessionId: string): Request[] {
  const seen: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith(`/api/sessions/${sessionId}/prompt`)) {
      seen.push(r);
    }
  });
  return seen;
}

async function width(page: Page, testId: string): Promise<number> {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) throw new Error(`${testId} is not visible`);
  return Math.round(box.width);
}

async function dragBy(page: Page, name: string, dx: number) {
  const sep = page.getByRole("separator", { name });
  const box = (await sep.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

/** The session header's Changes: beside the chat on desktop, a drawer over it on compact. */
async function openChanges(page: Page): Promise<Locator> {
  await page
    .getByRole("button", { name: /^Changes\b/ })
    .first()
    .click();
  const view = page.getByTestId("inspector");
  await expect(view).toHaveAttribute("data-view", "changes");
  await expect(view).toBeVisible();
  return view;
}

/** One of the session's views or actions, from the header's Tools list. */
async function openTool(page: Page, name: string): Promise<Locator> {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByTestId("tools")
    .getByRole("button", { name: new RegExp(`^${name}\\b`) })
    .click();
  return page.getByTestId("inspector");
}

/** Model, effort, context and trackers are behind the composer's one summary. */
async function openActivity(page: Page): Promise<Locator> {
  const composer = page.getByTestId("composer");
  await composer.getByRole("button", { name: /^Activity/ }).click();
  await expect(composer.getByTestId("activity-detail")).toBeVisible();
  return composer;
}

/** Pick from the session list's host and scope menu. */
async function chooseInList(page: Page, name: string) {
  await page.getByTestId("host-filter").click();
  await page.getByRole("menuitemradio", { name, exact: true }).first().click();
}

/** A session's row in the list, whatever its link opens in the session. */
const rowOf = (page: Page, id: string) =>
  page.getByTestId("navigator").locator(`[data-testid="session-row"][href^="/code/${id}"]`);

/**
 * A prompt whose one command succeeds, so the finished turn folds into a work row. The other
 * fixtures' calls stay in view: TOOL-ROWS fails, and LONG-TRANSCRIPT's has an adapter's card.
 */
const foldedRun = (state: E2EState, info: TestInfo) =>
  `PHASE3-WRITE:${Buffer.from(`${state.root}/run-${uid(info)}.txt`).toString("base64url")}`;

/** A session with a folded run, then an answer long enough to scroll. */
async function runThenLongAnswer(api: Api, state: E2EState, info: TestInfo, title: string) {
  const id = await createSession(
    api,
    state,
    `${title} ${uid(info)}`,
    foldedRun(state, info),
    (s) => s.runtime === "idle" && !!s.lastAssistantText,
  );
  await api("POST", `/api/sessions/${id}/prompt`, { text: `LONG-TRANSCRIPT ${title}` });
  await poll("the long answer", async () => {
    const s = await api("GET", `/api/sessions/${id}`);
    return s.runtime === "idle" && /Paragraph \d+ of the long answer/.test(s.lastAssistantText);
  });
  return id;
}

test.describe("desktop coding view", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("navigator is 320 px by default and clamps to 220-360", async ({ page, state }, info) => {
    // Compact has less room: its widest list is also its default.
    const max = viewportOf(info) === "compact" ? 300 : 360;
    const initial = Math.min(320, max);
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("conversation")).toBeVisible();
    const sep = page.getByRole("separator", { name: "Resize navigator" });
    expect(await width(page, "navigator")).toBe(initial);
    await expect(sep).toHaveAttribute("aria-valuenow", String(initial));

    await dragBy(page, "Resize navigator", 500);
    expect(await width(page, "navigator")).toBe(max);
    await expect(sep).toHaveAttribute("aria-valuenow", String(max));

    await dragBy(page, "Resize navigator", -500);
    expect(await width(page, "navigator")).toBe(220);

    // Keyboard equivalents: End/Home clamp, Enter resets.
    await sep.focus();
    await page.keyboard.press("End");
    await expect(sep).toHaveAttribute("aria-valuenow", String(max));
    await page.keyboard.press("Home");
    await expect(sep).toHaveAttribute("aria-valuenow", "220");
    await page.keyboard.press("Enter");
    await expect(sep).toHaveAttribute("aria-valuenow", String(initial));
    expect(await width(page, "navigator")).toBe(initial);

    // The size is remembered per device.
    await dragBy(page, "Resize navigator", -40);
    const remembered = await width(page, "navigator");
    await page.reload();
    await expect(page.getByTestId("navigator")).toBeVisible();
    expect(await width(page, "navigator")).toBe(remembered);

    // The conversation keeps at least 420 px.
    expect(await width(page, "conversation")).toBeGreaterThanOrEqual(420);

    // Nothing is beside the chat until it is asked for.
    await expect(page.getByTestId("session-reader")).toHaveCount(0);
    await openChanges(page);
    const tools = page.getByRole("separator", { name: "Resize tools" });
    if (viewportOf(info) === "desktop") {
      expect(await width(page, "session-reader")).toBe(380);
      await tools.focus();
      await page.keyboard.press("End");
      await expect(tools).toHaveAttribute("aria-valuenow", "600");
      expect(await width(page, "session-reader")).toBe(600);
      await page.keyboard.press("Home");
      expect(await width(page, "session-reader")).toBe(320);
      expect(await width(page, "conversation")).toBeGreaterThanOrEqual(420);
    } else {
      // Compact: no three-pane squeeze; it is a drawer over the chat, not a pane.
      await expect(tools).toHaveCount(0);
    }
  });

  test("desktop panes separate and composer controls share the frame", async ({
    page,
    state,
  }, info) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("conversation")).toBeVisible();
    const navigator = page.getByTestId("navigator");
    const conversation = page.getByTestId("conversation");
    const desktop = viewportOf(info) === "desktop";
    if (desktop) {
      await openChanges(page);
      const navBox = (await navigator.boundingBox())!;
      const convBox = (await conversation.boundingBox())!;
      const readerBox = (await page.getByTestId("session-reader").boundingBox())!;
      expect(Math.round(convBox.x - navBox.x - navBox.width)).toBe(6);
      expect(Math.round(readerBox.x - convBox.x - convBox.width)).toBe(6);
      expect(Math.abs(navBox.y - convBox.y)).toBeLessThanOrEqual(1);
    }

    const card = page.getByTestId("composer-card");
    await expect(card).toBeVisible();
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // At rest the settings are one summary; opened, they fit the same column.
    const composer = page.getByTestId("composer");
    const context = composer.getByRole("button", { name: /^Context/ });
    await expect(context).toHaveCount(0);
    await openActivity(page);
    await expect(context).toBeVisible();
    await context.click();
    await expect(page.getByRole("heading", { name: "Context" })).toBeVisible();
    await page.keyboard.press("Escape");

    if (desktop) {
      await page.setViewportSize({ width: 1200, height: 900 });
      const separator = page.getByRole("separator", { name: "Resize navigator" });
      await separator.focus();
      await page.keyboard.press("End");
      await expect.poll(() => width(page, "conversation")).toBeGreaterThanOrEqual(420);
    }
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await composer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("long session titles do not overlap header controls @smoke", async ({
    page,
    state,
    api,
  }, info) => {
    // The branch is long too (but short enough for Pi's session directory, which is named after
    // the worktree path): the line under the title must give way as the title does.
    const branch = `header-${uid(info)}-${"a-long-branch-name-with-plenty-of-words-".repeat(2)}end`;
    const title = `Header ${"a long session title with plenty of words ".repeat(4)}${branch}`;
    const opened = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      hostId: state.hostId,
      branch,
      title: title.slice(0, 200),
    });
    const id: string = opened.session.id;
    await poll("the header branch session", async () => {
      const session = await api("GET", `/api/sessions/${id}`);
      return session.workspaceId && session.runtime === "idle";
    });
    await page.goto(`/code/${id}`);
    const heading = page.getByRole("heading", { name: /^Header a long session title/ });
    await expect(heading).toBeVisible();
    const header = page.locator("header").filter({ has: heading });
    // State, repository, branch and host are said once, under the title.
    await expect(header.getByTestId("session-meta")).toContainText(
      `${state.projectName} · ${branch} · ${state.hostName}`,
    );

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(viewport);
      // Every title/state pill must stay inside its flex group, not paint over the actions.
      await expect
        .poll(() =>
          heading.locator("..").evaluate((group) => {
            const bounds = group.getBoundingClientRect();
            return Array.from(group.children).every((child) => {
              const rect = child.getBoundingClientRect();
              return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
            });
          }),
        )
        .toBe(true);
      const titleBox = (await heading.boundingBox())!;
      expect(await heading.evaluate((el) => el.scrollWidth)).toBeGreaterThan(titleBox.width);
      for (const name of [/^Changes\b/, /^Tools$/, /^Session menu$/]) {
        const action = (await header.getByRole("button", { name }).boundingBox())!;
        expect(action.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
        expect(action.x + action.width).toBeLessThanOrEqual(viewport.width);
      }
      await header.getByRole("button", { name: "Session menu", exact: true }).click();
      await expect(page.getByRole("menu", { name: "Session menu", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });

  test("Changes opens on request and gives the chat its place back", async ({
    page,
    state,
  }, info) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("conversation")).toBeVisible();
    const inspector = page.getByTestId("inspector");
    await expect(inspector).toHaveCount(0);
    const before = await width(page, "conversation");
    const changes = page.getByRole("button", {
      name: `Changes, ${state.changedFiles.length} files`,
    });
    await changes.click();
    await expect(inspector.getByRole("list", { name: "Changed files" })).toBeVisible();
    if (viewportOf(info) === "desktop") {
      expect(await width(page, "conversation")).toBeLessThan(before);
      await expect(page.getByTestId("composer")).toBeVisible();
      await page.getByRole("button", { name: "Close Changes", exact: true }).click();
    } else {
      // Compact: a temporary drawer over the conversation.
      const drawer = page.getByRole("dialog", { name: "Changes" });
      await expect(drawer.getByTestId("inspector")).toBeVisible();
      await expect(drawer.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(changes).toBeFocused();
    }
    await expect(inspector).toHaveCount(0);
    expect(await width(page, "conversation")).toBe(before);
    // Opening a session again starts with the conversation.
    await page.reload();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(inspector).toHaveCount(0);
  });

  test("Cmd+K opens the palette and jumps to a session", async ({ page, state, api }, info) => {
    if (viewportOf(info) === "mobile") test.skip();
    const title = `Palette ${uid(info)}`;
    const id = await createSession(api, state, title, "hello");
    await page.goto("/code");
    await expect(page.getByTestId("navigator")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search" }).fill(title.slice(0, 14));
    await expect(page.getByTestId("palette-item").first()).toContainText(title);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/code/${id}`));
  });

  test("Ctrl+j/k/n/p navigate palette results without closing or editing the query", async ({
    page,
  }) => {
    await page.goto("/code");
    await expect(page.getByTestId("navigator")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog", { name: "Command palette" });
    const search = dialog.getByRole("combobox", { name: "Search" });
    await search.fill("Go to");
    const options = dialog.getByRole("option");
    await expect(options.nth(2)).toBeVisible();
    for (const [key, index] of [
      ["Control+j", 1],
      ["Control+n", 2],
      ["Control+k", 1],
      ["Control+p", 0],
      ["Control+p", 0],
    ] as const) {
      await search.press(key);
      await expect(options.nth(index)).toHaveAttribute("aria-selected", "true");
      await expect(search).toHaveValue("Go to");
      await expect(search).toBeFocused();
    }
    await search.fill("no-matching-command-xyz");
    await search.press("Control+n");
    await expect(dialog.getByText("No results", { exact: true })).toBeVisible();
    await search.fill("Go to");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await search.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("A tool call is one line and opens its detail", async ({ page, state, api }, info) => {
    const id = await createSession(
      api,
      state,
      `Tool rows ${uid(info)}`,
      "TOOL-ROWS check",
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    await page.goto(`/code/${id}`);
    const transcript = page.getByTestId("transcript");
    // A failure is never folded away: its line is in the conversation itself.
    const row = transcript.getByTestId("tool-row").first();
    await expect(row).toBeVisible();
    await expect(transcript.getByTestId("work-row")).toHaveCount(0);
    await expect(row).toContainText("Ran");
    await expect(row).toContainText("echo tool-rows-out; exit 3");
    await expect(row).toContainText("failed");
    await expect(row).toHaveAttribute("data-kind", "command");
    // Closed, the row is the line alone; opening it shows the command and its output in place.
    await expect(row.locator("pre")).toHaveCount(0);
    await row.getByRole("button").first().click();
    await expect(row.getByText("$ echo tool-rows-out; exit 3")).toBeVisible();
    await expect(row.getByText(/^Output/)).toBeVisible();
    await expect(row.locator("pre").filter({ hasText: /^tool-rows-out/ })).toBeVisible();

    // A turn whose calls all succeeded is one line that opens to them.
    await api("POST", `/api/sessions/${id}/prompt`, { text: foldedRun(state, info) });
    const work = transcript.getByTestId("work-row");
    await expect(work).toHaveCount(1);
    await expect(work.locator("> summary")).toContainText(/^Worked.*ran 1 command/);
    const step = work.getByTestId("tool-row");
    await expect(step).toBeHidden();
    await work.locator("> summary").click();
    await expect(step).toBeVisible();
    await expect(step).toContainText("printf phase-three-approved");
    await expect(step).toHaveAttribute("data-kind", "command");
    await expect(step.locator("pre")).toHaveCount(0);
    await step.getByRole("button").first().click();
    await expect(step.getByText("$ printf phase-three-approved")).toBeVisible();
    await expect(row).toBeVisible();
  });

  test("expanded output keeps the reading position and resets on a new chat", async ({
    page,
    state,
    api,
  }, info) => {
    const other = await createSession(
      api,
      state,
      `Another chat ${uid(info)}`,
      foldedRun(state, info),
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    const id = await runThenLongAnswer(api, state, info, "Output layout");
    await page.goto(`/code/${id}`);
    const transcript = page.getByTestId("transcript");
    const latest = transcript.getByText("Paragraph 40 of the long answer.");
    await expect(latest).toBeInViewport();
    const toggle = async (name: string) => {
      await page.getByRole("button", { name: "Session menu" }).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    await expect(transcript.getByTestId("work-row")).toHaveCount(1);
    await toggle("Expand output");
    await expect(latest).toBeInViewport();
    await expect(transcript.getByTestId("work-row")).toHaveCount(0);
    await transcript.evaluate((el) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
    });
    await expect(page.getByTestId("jump-to-latest")).toBeVisible();
    const paragraph = transcript.getByText("Paragraph 22 of the long answer.");
    const top = (await paragraph.boundingBox())!.y;
    await toggle("Collapse output");
    await expect(transcript.getByTestId("work-row")).toHaveCount(1);
    expect(Math.abs((await paragraph.boundingBox())!.y - top)).toBeLessThan(2);
    await toggle("Expand output");
    await rowOf(page, other).click();
    await expect(page.getByTestId("transcript").getByTestId("work-row")).toHaveCount(1);
  });

  test("Jump to latest does not autoscroll while reading", async ({ page, state, api }, info) => {
    const id = await runThenLongAnswer(api, state, info, "Reading");
    await page.goto(`/code/${id}`);
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("Paragraph 40 of the long answer.")).toBeInViewport();
    await expect(page.getByTestId("jump-to-latest")).toHaveCount(0);
    // The finished turn's tool calls are folded into one row.
    await expect(transcript.getByTestId("work-row").first()).toBeVisible();
    await transcript.getByTestId("work-row").first().locator("> summary").click();
    await expect(transcript.getByTestId("tool-row").first()).toBeVisible();

    // Scroll up to read; the button appears without a count.
    await transcript.evaluate((el) => {
      el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
    });
    const jump = page.getByTestId("jump-to-latest");
    await expect(jump).toBeVisible();
    const reading = await transcript.evaluate((el) => el.scrollTop);

    // New events arrive: the viewport stays put and the button counts them.
    await api("POST", `/api/sessions/${id}/prompt`, {
      text: "Another message while reading",
    });
    await expect(page.getByTestId("jump-count")).toHaveText(/^\d+$/);
    await expect(transcript.getByText("Received: Another message while reading")).toBeAttached();
    expect(Math.abs((await transcript.evaluate((el) => el.scrollTop)) - reading)).toBeLessThan(3);
    await expect(
      transcript.getByText("Received: Another message while reading"),
    ).not.toBeInViewport();

    await jump.click();
    await expect(jump).toHaveCount(0);
    await expect(transcript.getByText("Received: Another message while reading")).toBeInViewport();
  });

  test("A pending question stands in for the composer until View conversation", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.question}`);
    const dock = page.getByTestId("request-dock");
    const composer = page.getByTestId("composer");
    await expect(dock).toContainText("Pick a fruit");
    await expect(composer).toBeHidden();
    await expect(page.locator('[data-testid="session-status"][data-kind="answer"]')).toHaveCount(0);
    // The question is not in the transcript, so scrolling leaves it in place.
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByTestId("interaction-card")).toHaveCount(0);
    const card = dock.getByTestId("interaction-card").first();
    await expect(card.getByRole("radio", { name: "Apple" })).toBeVisible();
    await transcript.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(card).toBeInViewport();
    // Minimized it is one strip: its title and the way back, no second set of answers.
    await dock.getByRole("button", { name: "View conversation" }).click();
    await expect(card).toHaveCount(0);
    await expect(dock).toContainText("Pick a fruit");
    await expect(dock.getByRole("button")).toHaveCount(1);
    // With the composer back, its Stop is the only one.
    await expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(
      page.getByTestId("conversation").getByRole("button", { name: "Stop" }),
    ).toHaveCount(1);
    const box = page.getByLabel("Message to Pi");
    await box.fill("later");
    await expect(composer.getByRole("button", { name: "Queue message" })).toBeVisible();
    await expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
    // Responding keeps the unsent message, and a half-made choice outlives reading the chat.
    await dock.getByRole("button", { name: "Respond" }).click();
    await expect(composer).toBeHidden();
    await card.getByText("Apple", { exact: true }).click();
    await expect(card.getByRole("radio", { name: "Apple" })).toBeChecked();
    await dock.getByRole("button", { name: "View conversation" }).click();
    await expect(box).toHaveValue("later");
    await box.fill("");
    // The transcript points to the same request instead of holding a copy of it.
    await transcript.getByTestId("interaction-link").getByRole("button").click();
    await expect(card.getByRole("radio", { name: "Apple" })).toBeChecked();
    await expect(page.getByTestId("interaction-card")).toHaveCount(1);
  });

  test("While Pi works, Send queues and the message is listed", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(
      api,
      state,
      `Queue ${uid(info)}`,
      "ASK-FRUIT please",
      (s) => s.runtime === "waiting_input",
    );
    const prompts = promptRequests(page, id);
    await page.goto(`/code/${id}`);
    await page.getByRole("button", { name: "View conversation" }).click();
    const composer = page.getByTestId("composer");
    const box = page.getByLabel("Message to Pi");
    const text = `queued ${uid(info)}`;
    await expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
    await box.fill(text);
    // Steer or Queue is chosen in sight, and Send is named for what it will do.
    const modes = composer.getByRole("group", { name: "While Pi works" });
    const send = composer.getByTestId("send");
    await expect(modes.getByRole("button", { name: "Queue" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await modes.getByRole("button", { name: "Steer" }).click();
    await expect(send).toHaveAccessibleName("Steer");
    await modes.getByRole("button", { name: "Queue" }).click();
    await expect(send).toHaveAccessibleName("Queue message");
    await composer.getByRole("button", { name: "Queue message" }).click();
    await expect.poll(() => prompts.length).toBe(1);
    expect(prompts[0]!.postDataJSON().mode).toBe("followUp");
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("queued-messages")).toContainText(text, {
      timeout: 15_000,
    });
    // Edit queue takes the message back out of Pi's queue and into the draft.
    await composer.getByRole("button", { name: "Edit queue" }).click();
    await expect(box).toHaveValue(text);
    await expect(page.getByTestId("queued-messages")).toHaveCount(0);
    await box.fill("");

    // Stop interrupts at once, with no confirmation, and hands a queued message back.
    await box.fill(text);
    await composer.getByRole("button", { name: "Queue message" }).click();
    await expect(page.getByTestId("queued-messages")).toContainText(text, { timeout: 15_000 });
    await composer.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("dialog", { name: "Stop this session?" })).toHaveCount(0);
    await expect(box).toHaveValue(text);
    await expect(composer.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await box.fill("");
  });

  test("A question hides its tool row and takes number keys", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(
      api,
      state,
      `Keys ${uid(info)}`,
      "ASK-TOPPINGS please",
      (s) => s.runtime === "waiting_input",
    );
    await poll("pending toppings question", async () => {
      const list: any[] = await api("GET", `/api/interactions?sessionId=${id}&state=pending`);
      return list.length > 0 && list[0].kind === "question" && !!list[0].toolCallId;
    });
    await page.goto(`/code/${id}`);
    const dock = page.getByTestId("request-dock");
    await expect(dock).toContainText("Which toppings do you want?");
    // The dock stands for the call: no ask_user_question row in the transcript.
    await expect(page.getByTestId("transcript").getByTestId("tool-row")).toHaveCount(0);
    await expect(dock.locator("kbd")).toHaveCount(3);
    // Keys count only outside a text field.
    const search = page.getByRole("searchbox", { name: "Search sessions" });
    await search.pressSequentially("13");
    await expect(search).toHaveValue("13");
    await expect(dock.getByRole("checkbox", { name: /Cheese/ })).not.toBeChecked();
    await search.fill("");
    await search.blur();
    await page.keyboard.press("1");
    await page.keyboard.press("3");
    await expect(dock.getByRole("checkbox", { name: /Cheese/ })).toBeChecked();
    await expect(dock.getByRole("checkbox", { name: /Basil/ })).toBeChecked();
    await expect(dock.getByRole("checkbox", { name: /Olives/ })).not.toBeChecked();
    await dock.getByRole("button", { name: "Submit answers" }).click();
    await expect(
      page.getByTestId("transcript").getByText(/Got your toppings\. Toppings: Cheese, Basil/),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("interaction-outcome")).toContainText(
      "Which toppings do you want?",
    );
  });

  test("archived session: no status bar, and the composer still sends", async ({
    page,
    state,
    api,
  }, info) => {
    const id = await createSession(api, state, `Archived ${uid(info)}`, "hello");
    await page.goto(`/code/${id}`);
    const conversation = page.getByTestId("conversation");
    await expect(page.getByTestId("transcript")).toBeVisible();
    await api("POST", `/api/sessions/${id}/archive`);
    // An archived session is not in the snapshot, but its URL still opens after a reload.
    await page.reload();
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(page.getByTestId("session-status")).toHaveCount(0);
    await expect(conversation.getByRole("button", { name: "Resume" })).toHaveCount(0);
    await page.getByRole("button", { name: "Session menu" }).click();
    await expect(page.getByRole("menuitem", { name: /^Unarchive/ })).toBeVisible();
    await page.keyboard.press("Escape");
    // Sending from the composer unarchives it.
    const box = page.getByLabel("Message to Pi");
    await box.fill("again");
    await box.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("again");
    await page.getByRole("button", { name: "Session menu" }).click();
    await expect(page.getByRole("menuitem", { name: /^Archive/ })).toBeVisible();
  });

  test("notices are compact rows", async ({ page, state, api }, info) => {
    const id = await createSession(api, state, `Notice ${uid(info)}`, "hello");
    await api("POST", `/api/sessions/${id}/prompt`, { text: "/fixture-hello" });
    await page.goto(`/code/${id}`);
    const notice = page
      .getByTestId("transcript")
      .getByTestId("notice")
      .filter({ hasText: "fixture hello" });
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("data-level", "info");
    const box = (await notice.boundingBox())!;
    expect(box.height).toBeLessThan(28);
  });

  test(
    "Enter sends, Shift+Enter adds a newline",
    { tag: "@smoke" },
    async ({ page, state, api }, info) => {
      const id = await createSession(api, state, `Enter ${uid(info)}`, "hello there");
      const prompts = promptRequests(page, id);
      await page.goto(`/code/${id}`);
      const box = page.getByLabel("Message to Pi");
      await box.click();
      await page.keyboard.type("first line");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("second line");
      await expect(box).toHaveValue("first line\nsecond line");
      expect(prompts).toHaveLength(0);

      const sent = page.waitForRequest(
        (r) => r.method() === "POST" && r.url().endsWith(`/api/sessions/${id}/prompt`),
      );
      await page.keyboard.press("Enter");
      const req = await sent;
      expect(req.postDataJSON().text).toBe("first line\nsecond line");
      await expect(box).toHaveValue("");
      await expect(page.getByTestId("transcript").getByText("Received: first line")).toBeVisible();
      expect(prompts).toHaveLength(1);
    },
  );

  test("model popover and slash picker list every command", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const composer = await openActivity(page);
    const modelButton = composer.getByRole("button", {
      name: /^Model: Mock 1/,
    });
    await expect(modelButton).toBeVisible();
    await modelButton.click();
    const dialog = page.getByRole("dialog", { name: "Model" });
    await expect(dialog).toBeVisible();
    await expect(page.getByLabel("Search models")).toBeFocused();
    await page.keyboard.type("2");
    await expect(dialog.getByRole("button", { name: /Mock 2/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Mock 1/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(modelButton).toBeFocused();

    const box = page.getByLabel("Message to Pi");
    await box.click();
    await page.keyboard.type("/fix");
    const list = page.getByRole("listbox", { name: "Commands" });
    await expect(list.getByRole("option", { name: /fixture-hello/ })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(box).toHaveValue("/fixture-hello ");
    // Pi's terminal-only built-ins are never chat actions; one typed in full says why.
    await box.fill("/sett");
    await expect(list.getByRole("option", { name: /^\/settings/ })).toHaveCount(0);
    await box.fill("/settings");
    await expect(list).toHaveCount(0);
    await expect(composer.getByText("/settings is a Pi terminal command")).toBeVisible();
    await box.fill("/tr");
    await expect(list.getByRole("option", { name: /^\/tree/ })).toContainText("PiFi");
    await box.fill("");
    await expect(composer.getByRole("button", { name: /^Context/ })).toBeVisible();
    await expect(box).toHaveAttribute("placeholder", "Message Pi… (/ for commands)");
  });

  test("Commands in the Add menu start a command only in an empty draft", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const composer = page.getByTestId("composer");
    const box = page.getByLabel("Message to Pi");
    await box.fill("");
    await composer.getByRole("button", { name: "Add" }).click();
    await page.getByRole("menuitem", { name: "Commands" }).click();
    await expect(box).toHaveValue("/");
    await expect(page.getByRole("listbox", { name: "Commands" })).toBeVisible();
    await box.fill("keep this text");
    await composer.getByRole("button", { name: "Add" }).click();
    await page.getByRole("menuitem", { name: "Commands" }).click();
    await expect(box).toHaveValue("keep this text");
    await expect(page.getByRole("dialog", { name: "Commands" })).toBeVisible();
    await page
      .getByRole("dialog", { name: "Commands" })
      .getByRole("button", { name: "Close" })
      .click();
    await expect(page.getByRole("dialog", { name: "Commands" })).toHaveCount(0);
    await box.fill("");
  });

  test("effort slider on a reasoning model", async ({ page, state, api }, info) => {
    const id = await createSession(api, state, `Effort ${uid(info)}`, "hello there");
    await page.goto(`/code/${id}`);
    const composer = await openActivity(page);
    await composer.getByRole("button", { name: /^Model: / }).click();
    await page
      .getByRole("dialog", { name: "Model" })
      .getByRole("button", { name: /Mock 2/ })
      .click();
    const effort = composer.getByRole("button", { name: /^Effort: / });
    await expect(effort).toBeVisible();
    await effort.click();
    const slider = page
      .getByRole("dialog", { name: "Effort" })
      .getByRole("slider", { name: "Effort" });
    await expect(slider).toBeVisible();
    const sent = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith(`/api/sessions/${id}/thinking`),
    );
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    const outline = await page
      .locator('[data-effort-dot="selected"]')
      .evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe("none");
    await page.keyboard.press("End");
    expect((await sent).postDataJSON().level).toBe("high");
    await expect(composer.getByRole("button", { name: "Effort: high" })).toBeVisible();
  });

  test(
    "Files: tree, highlighted preview and markdown",
    { tag: "@smoke" },
    async ({ page, state }, info) => {
      test.skip(viewportOf(info) !== "desktop", "Desktop only");
      await page.goto(`/code/${state.sessions.long}`);
      const inspector = await openTool(page, "Files");
      const tree = inspector.getByRole("tree", { name: "Workspace files" });
      const src = tree.getByRole("treeitem", { name: /^src/ });
      await expect(src.getByTitle("Contains changes")).toBeVisible();
      await src.click();
      const wide = tree.getByRole("treeitem", { name: /wide\.ts/ });
      await expect(wide.getByTitle(/Added|Modified|Untracked/)).toBeVisible();
      await wide.click();
      const viewer = page.getByTestId("document-view");
      await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
      const code = viewer.getByRole("region", { name: "File contents" });
      await expect(code).toBeVisible();
      await expect(code).toContainText("export const short = 1;");
      await expect(code.locator("[data-line-number]").first()).toHaveAttribute(
        "data-line-number",
        "1",
      );
      await expect
        .poll(() => code.locator(".pifi-code span[style], span[style]").count())
        .toBeGreaterThan(0);
      await viewer.getByRole("button", { name: "Wrap lines" }).click();
      await expect(viewer.getByRole("button", { name: "Don't wrap lines" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      // One thing is read at a time: Back returns to the tree as it was left. A second single
      // click replaces the preview tab instead of adding one.
      await page.getByRole("button", { name: "Back in workspace" }).click();
      await expect(wide).toBeVisible();
      await tree.getByRole("treeitem", { name: /^docs/ }).click();
      await tree.getByRole("treeitem", { name: /guide\.md/ }).click();
      await expect(viewer.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();
      const tabs = page.getByRole("tablist", { name: "Open files" }).getByRole("tab");
      await expect(tabs).toHaveCount(2);
      await viewer.getByRole("radio", { name: "Source" }).click();
      await expect(viewer.getByRole("region", { name: "File contents" })).toBeVisible();
      // The chat is one tab away, and the viewer is hidden while it shows.
      await page.getByRole("tab", { name: "Chat" }).click();
      await expect(viewer).toBeHidden();
      await expect(page.getByTestId("conversation")).toBeVisible();
    },
  );

  test("Files: go to file, changed only and breadcrumbs", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Desktop only");
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openTool(page, "Files");
    const tree = inspector.getByRole("tree", { name: "Workspace files" });
    const filter = inspector.getByRole("searchbox", { name: "Filter files" });
    await filter.fill("wide");
    const match = tree.getByRole("treeitem", { name: /src\/wide\.ts/ });
    await expect(match).toBeVisible();
    await expect(inspector.getByText(/ of \d+ files$/)).toBeVisible();
    await match.click();
    const viewer = page.getByTestId("document-view");
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    await viewer
      .getByRole("navigation", { name: "Folder" })
      .getByRole("button", { name: "src" })
      .click();
    await expect(tree.getByRole("treeitem", { name: /^wide\.ts/ })).toBeVisible();
    await inspector.getByRole("button", { name: "Changed files only" }).click();
    await expect(tree.getByRole("treeitem", { name: /src\/wide\.ts/ })).toBeVisible();
  });

  test("the session's views keep their state and share one diff", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Desktop only");
    const diffs: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (r.method() === "GET" && u.pathname.endsWith("/diff") && !u.searchParams.has("file")) {
        diffs.push(r.url());
      }
    });
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // Nothing reads the workspace before one of its views is asked for.
    expect(diffs).toEqual([]);
    const inspector = await openTool(page, "Files");
    const tree = inspector.getByRole("tree", { name: "Workspace files" });
    await tree.getByRole("treeitem", { name: /^src/ }).click();
    await tree.getByRole("treeitem", { name: /wide\.ts/ }).click();
    const viewer = page.getByTestId("document-view");
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    await openChanges(page);
    const back = page.getByRole("button", { name: "Back in workspace" });
    await back.click();
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    await back.click();
    await expect(tree.getByRole("treeitem", { name: /wide\.ts/ })).toBeVisible();
    expect(diffs).toHaveLength(1);
  });

  test(
    "History draws the graph and shows a commit",
    { tag: "@smoke" },
    async ({ page, state }, info) => {
      test.skip(viewportOf(info) !== "desktop", "Desktop only");
      await page.goto(`/code/${state.sessions.long}`);
      const inspector = await openTool(page, "History");
      const list = inspector.getByRole("list", { name: "Commit graph" });
      const rows = list.getByRole("button");
      await expect(rows.first()).toBeVisible();
      const divider = inspector.getByRole("separator", { name: "Resize commit graph" });
      const before = Number(await divider.getAttribute("aria-valuenow"));
      await divider.focus();
      await page.keyboard.press("ArrowDown");
      await expect(divider).toHaveAttribute("aria-valuenow", String(before + 16));
      await divider.press("Enter");
      const first = rows.filter({ hasNotText: /^Uncommitted changes/ }).first();
      await first.click();
      await expect(first).toHaveAttribute("aria-current", "true");
      const detail = inspector.getByRole("region", { name: "Commit details" });
      await expect(detail).toBeVisible();
      await expect(detail.getByRole("button", { name: "Copy SHA" })).toBeVisible();
    },
  );

  test("Changes switches between all and uncommitted work", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Desktop only");
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openChanges(page);
    const scope = inspector.getByRole("radiogroup", { name: "Changes scope" });
    await scope.getByRole("radio", { name: /^Uncommitted/ }).click();
    await expect(inspector.getByRole("heading", { name: "Uncommitted changes" })).toBeVisible();
    await scope.getByRole("radio", { name: /^All changes/ }).click();
    await expect(inspector.getByRole("heading", { name: /^Against / })).toBeVisible();
  });

  test("review comments are batched into one follow-up", async ({ page, state, api }, info) => {
    const id = await createSession(api, state, `Review ${uid(info)}`, "hello review");
    const prompts = promptRequests(page, id);
    await page.goto(`/code/${id}`);
    const inspector = await openChanges(page);
    await inspector.getByRole("button", { name: /docs\/guide\.md/ }).click();
    const viewer = page.getByTestId("document-view");
    await expect(viewer.getByRole("region", { name: "Diff of docs/guide.md" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send as one follow-up" })).toHaveCount(0);

    const addComment = async (line: number, text: string) => {
      await viewer.getByRole("button", { name: `Comment on line ${line}` }).click();
      const dialog = page.getByRole("dialog", { name: "Add review comment" });
      await dialog.getByRole("textbox").fill(text);
      await dialog.getByRole("button", { name: "Add comment" }).click();
      await expect(dialog).toHaveCount(0);
    };
    await addComment(3, "Say more on the first line");
    await addComment(4, "Drop the second line");
    await expect(viewer.getByText("2 review comments")).toBeVisible();
    await expect(viewer.getByText("Say more on the first line")).toBeVisible();
    await expect(viewer.getByText("Drop the second line")).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Send as one follow-up" })).toBeEnabled();
    // Changes shows the same comments and sends the same message.
    await openChanges(page);
    await expect(inspector.getByRole("heading", { name: "Review comments (2)" })).toBeVisible();
    expect(prompts).toHaveLength(0);

    await inspector.getByRole("button", { name: "Send as one follow-up" }).click();
    await expect(page.getByText("Review comments sent as one follow-up.")).toBeVisible();
    await expect(inspector.getByRole("region", { name: "Review" })).toHaveCount(0);
    expect(prompts).toHaveLength(1);
    const text: string = prompts[0]!.postDataJSON().text;
    expect(text).toContain("docs/guide.md:3");
    expect(text).toContain("Say more on the first line");
    expect(text).toContain("docs/guide.md:4");
    expect(text).toContain("Drop the second line");
    await page.waitForTimeout(500);
    expect(prompts).toHaveLength(1);
  });

  test("long diff lines keep the line numbers visible", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openChanges(page);
    await inspector.getByRole("button", { name: /src\/wide\.ts/ }).click();
    const viewer = page.getByTestId("document-view");
    const layout = viewer.getByRole("radiogroup", { name: "Diff layout" });
    if (await layout.isVisible()) await layout.getByRole("radio", { name: "Unified" }).click();
    const diff = viewer.getByRole("region", { name: "Diff of src/wide.ts" });
    const scroller = diff.locator(".overflow-x-auto");
    await expect(scroller).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    // Clicking the long line opens the comment form without scrolling sideways.
    await diff.getByRole("button", { name: "Comment on line 2" }).click();
    const dialog = page.getByRole("dialog", { name: "Add review comment" });
    await expect(dialog).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // Scrolled sideways, the gutter stays pinned inside the scroller.
    await scroller.evaluate((el) => {
      el.scrollLeft = 300;
    });
    const row = diff.locator("tr", {
      has: page.getByRole("button", { name: "Comment on line 2" }),
    });
    const gutter = row.locator("td").first();
    const sBox = (await scroller.boundingBox())!;
    const gBox = (await gutter.boundingBox())!;
    expect(gBox.x).toBeGreaterThanOrEqual(sBox.x - 1);
    await expect(gutter).toContainText("2");
  });

  test("changed files open as diffs in the viewer", async ({ page, state }, info) => {
    const compact = viewportOf(info) === "compact";
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openChanges(page);
    const viewer = page.getByTestId("document-view");
    await inspector.getByRole("button", { name: /src\/wide\.ts/ }).click();
    await expect(viewer.getByRole("region", { name: "Diff of src/wide.ts" })).toBeVisible();
    // The diff takes the list's place; on compact the drawer closes to show it.
    await expect(inspector).toBeHidden();
    if (compact) await expect(page.getByRole("dialog", { name: "Changes" })).toHaveCount(0);

    const tabs = page.getByRole("tablist", { name: "Open files" }).getByRole("tab");
    await expect(tabs).toHaveCount(2);
    const label = await viewer
      .getByRole("region", { name: /^Diff of / })
      .getAttribute("aria-label");
    const next = viewer.getByRole("button", { name: "Next file" });
    const step = (await next.isEnabled())
      ? next
      : viewer.getByRole("button", { name: "Previous file" });
    await step.click();
    await expect(viewer.getByRole("region", { name: /^Diff of / })).not.toHaveAttribute(
      "aria-label",
      label!,
    );
    await expect(tabs).toHaveCount(2);

    // Esc with focus in the viewer returns to the chat and keeps the tab.
    await viewer.getByRole("heading").first().click();
    await viewer.focus();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(page.getByTestId("transcript")).toBeVisible();
    if (compact) {
      // Without room beside the chat, the tabs stay over it.
      await expect(tabs).toHaveCount(2);
      await tabs.nth(1).click();
    } else await openTool(page, "Open files");
    await expect(viewer).toBeVisible();
    await expect(tabs).toHaveCount(2);

    if (!compact) {
      await page.getByRole("button", { name: "Maximize viewer" }).click();
      await expect(page.getByTestId("navigator")).toBeHidden();
      await expect(page.getByTestId("transcript")).toBeHidden();
      await page.getByRole("button", { name: "Restore panes" }).click();
      await expect(page.getByTestId("navigator")).toBeVisible();
      await expect(page.getByTestId("transcript")).toBeVisible();
    }

    await page.getByRole("button", { name: /^Close .* \(changes\)$/ }).click();
    await expect(page.getByRole("tablist", { name: "Open files" })).toHaveCount(0);
    await expect(page.getByTestId("conversation")).toBeVisible();
  });

  test("Tools lists the session's views by group, and search finds one by its use", async ({
    page,
    state,
  }, info) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // The chat reaches the window's edge: no bar of icons stands there.
    const conversation = (await page.getByTestId("conversation").boundingBox())!;
    expect(conversation.x + conversation.width).toBeCloseTo(page.viewportSize()!.width, 0);
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    const tools = page.getByTestId("tools");
    for (const [group, names] of [
      ["Project", ["Changes", "History", "Files", "Quick Actions"]],
      ["Session", ["Details", "Model and context", "Conversation tree", "Diagnostics"]],
    ] as const) {
      const section = tools.getByRole("region", { name: group, exact: true });
      await expect(section.getByRole("heading", { name: group, exact: true })).toBeVisible();
      for (const name of names) {
        await expect(
          section.getByRole("button", { name: new RegExp(`^${name}\\b`) }),
        ).toBeVisible();
      }
    }
    // Nothing backs a pull request here, so none is offered.
    await expect(tools.getByRole("button", { name: /^PR\b/ })).toHaveCount(0);
    const search = tools.getByRole("searchbox", { name: "Search tools" });
    await search.fill("commits");
    await expect(tools.getByRole("button", { name: /^Files\b/ })).toHaveCount(0);
    await expect(tools.getByRole("button", { name: /^History\b/ })).toBeVisible();
    await search.press("Enter");
    const inspector = page.getByTestId("inspector");
    await expect(inspector.getByRole("list", { name: "Commit graph" })).toBeVisible();
    // Back is the list again, with the search as it was; then nothing that matches.
    await page.getByRole("button", { name: "Back in workspace" }).click();
    await expect(search).toHaveValue("commits");
    await search.fill("nothing is called this");
    await expect(tools.getByText("No matching tools")).toBeVisible();
    if (viewportOf(info) === "compact") await page.keyboard.press("Escape");
    else await page.getByRole("button", { name: "Close Tools", exact: true }).click();
    await expect(inspector).toHaveCount(0);
  });

  test("keyboard-only navigation through the navigator", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    await expect(nav.getByRole("link", { name: /Question session/ })).toBeVisible();
    await nav.getByRole("searchbox", { name: "Search sessions" }).focus();

    const tabTo = async (pred: string, max = 80) => {
      for (let i = 0; i < max; i++) {
        await page.keyboard.press("Tab");
        const hit = await page.evaluate(
          (p) => (document.activeElement?.textContent ?? "").includes(p),
          pred,
        );
        if (hit) return;
      }
      throw new Error(`Tab never reached "${pred}"`);
    };

    // Tab to a session row and open it with Enter: a waiting one opens at its request.
    await tabTo("Question session");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/code/${state.sessions.question}\\?interaction=[^&]+$`),
    );
    await expect(
      page.getByTestId("conversation").getByRole("heading", { name: "Question session" }),
    ).toBeVisible();
    await expect(nav.getByRole("link", { name: /Question session/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("what the list shows is chosen once and persists", async ({ page, state }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const needs = nav
      .getByTestId("session-group")
      .getByRole("heading", { name: "Needs you", exact: true });
    await expect(needs).toBeVisible();
    await expect(rowOf(page, state.sessions.question)).toBeVisible();

    // The other host's sessions alone, with the open one kept, across a reload.
    await chooseInList(page, state.pty.hostName);
    await expect(rowOf(page, state.pty.release.sessionId)).toBeVisible();
    await expect(rowOf(page, state.sessions.question)).toHaveCount(0);
    await page.reload();
    await expect(nav.getByTestId("host-filter")).toContainText(state.pty.hostName);
    await expect(rowOf(page, state.pty.release.sessionId)).toBeVisible();
    await expect(rowOf(page, state.sessions.question)).toHaveCount(0);
    await expect(rowOf(page, state.sessions.long)).toBeVisible();

    await chooseInList(page, "All hosts");
    await page.reload();
    await expect(needs).toBeVisible();
    await expect(rowOf(page, state.sessions.question)).toBeVisible();
  });

  test("Review changes on the board opens Changes", async ({ page, state }) => {
    // What was read in another session has no say in what the link opens.
    await page.goto(`/code/${state.sessions.long}`);
    await expect(await openTool(page, "Files")).toHaveAttribute("data-view", "files");
    await page.goto(`/tasks/${state.tasks.review}`);
    const drawer = page.getByRole("dialog", {
      name: "Review the greeting copy",
    });
    await drawer.getByRole("link", { name: "Review changes" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/code/${state.reviewSessionId}\\?tab=changes`));
    const inspector = page.getByTestId("inspector");
    await expect(inspector).toBeVisible();
    await expect(inspector).toHaveAttribute("data-view", "changes");
  });

  test("palette inspects a scoped issue without starting it", async ({ page, state }) => {
    const fixture = await launcherFixture(page, state.projectId);
    await page.goto("/code");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox", { name: "Search" }).fill("Launcher fixture 1");
    await palette.getByText("#1 Launcher fixture 1").click();
    const launcher = page.getByRole("dialog", { name: "New session" });
    await expect(launcher.getByRole("heading", { name: "Launcher fixture 1" })).toBeVisible();
    await expect(launcher.getByText("Fixture description")).toBeVisible();
    expect(fixture.counts()).toEqual({ descriptions: 1, mutations: 0 });
    await launcher.getByRole("button", { name: "Cancel" }).click();
    expect(fixture.counts().mutations).toBe(0);
  });

  test("palette repository entry does not broaden the launcher scope and opens shared work only once", async ({
    page,
    state,
    api,
  }) => {
    const session = await api("GET", `/api/sessions/${state.sessions.long}`);
    const fixture = await launcherFixture(page, state.projectId, { session });
    await page.goto("/code");
    const scope = page.getByTestId("navigator").getByTestId("host-filter");
    await chooseInList(page, "Launcher board · GitHub");
    await expect(scope).toHaveAccessibleName("Host and scope: All hosts · Launcher board");
    const launcher = page.getByRole("dialog", { name: "New session" });
    await page.getByTestId("new-session").click();
    await expect(launcher.getByLabel("What should Pi do?")).toBeVisible();
    await launcher.getByRole("button", { name: "From an issue" }).click();
    await expect(launcher.getByText("Tracked by Launcher board")).toBeVisible();
    await expect(launcher.getByLabel("Repository", { exact: true })).toHaveCount(0);
    await expect(launcher.getByRole("button", { name: /#1 Launcher fixture 1/ })).toBeVisible();
    expect(fixture.repoReads).toEqual([]);
    await launcher.getByRole("button", { name: "Cancel" }).click();

    const searchPalette = async (query: string) => {
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByRole("combobox", { name: "Search" }).fill(query);
      return palette;
    };
    const projectPalette = await searchPalette("Browse repository issues Demo project");
    await projectPalette
      .getByText("Browse repository issues in Demo project", { exact: true })
      .click();
    await expect(launcher.getByText("Open issues in fixture/repo")).toBeVisible();
    await launcher.getByRole("button", { name: "Load more" }).click();
    await expect(
      launcher.getByRole("button", { name: /#17 Unassigned repository-only fix/ }),
    ).toBeVisible();
    await launcher.getByRole("button", { name: "Cancel" }).click();
    await expect(scope).toHaveAccessibleName("Host and scope: All hosts · Launcher board");

    const repoPalette = await searchPalette("Unassigned repository-only fix");
    await repoPalette.getByText("#17 Unassigned repository-only fix", { exact: true }).click();
    await expect(launcher.getByText("Repository description 17")).toBeVisible();
    expect(fixture.repoReads).toEqual([null, "second-page"]);
    expect(fixture.repoDescriptions).toEqual([17]);
    expect(fixture.repoStarts).toEqual([]);
    expect(fixture.counts()).toEqual({ descriptions: 0, mutations: 0 });
    await launcher.getByRole("button", { name: "Back to issues" }).click();
    await launcher.getByRole("button", { name: /#1 Launcher fixture 1/ }).click();
    await expect(launcher.getByText("Repository description 1")).toBeVisible();
    await expect(launcher.getByText(/Link branch on GitHub/)).toBeVisible();
    await launcher.getByRole("button", { name: "Start session", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/code/${session.id}$`));
    expect(fixture.repoStarts).toEqual([expect.objectContaining({ expectedNodeId: "issue-1" })]);

    const trackedPalette = await searchPalette("Launcher fixture 1");
    await trackedPalette
      .getByText("fixture/repo · Launcher board", { exact: true })
      .first()
      .click();
    await expect(launcher.getByText("Fixture description")).toBeVisible();
    await launcher.getByRole("button", { name: "Open session", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/code/${session.id}$`));
    expect(fixture.repoStarts).toHaveLength(1);
    expect(fixture.counts()).toEqual({ descriptions: 1, mutations: 0 });

    await page.goto(`/code/${session.id}?tab=task`);
    const details = page.getByTestId("inspector");
    await expect(details.getByRole("link", { name: "#1 Launcher fixture 1" })).toBeVisible();
    await details.getByRole("button", { name: "Read issue" }).click();
    await expect(
      page.getByRole("dialog", { name: "Read issue" }).getByText("Repository description 1"),
    ).toBeVisible();
    expect(fixture.counts()).toEqual({ descriptions: 1, mutations: 0 });
  });

  test("starting a selected issue makes one explicit request", async ({ page, state, api }) => {
    const fixture = await launcherFixture(page, state.projectId);
    const session = await api("GET", `/api/sessions/${state.sessions.long}`);
    await page.route("**/api/issues/*/open", (route) =>
      route.fulfill({ json: { session, created: false } }),
    );
    await page.goto("/code");
    await page.getByTestId("new-session").click();
    const launcher = page.getByRole("dialog", { name: "New session" });
    await launcher.getByRole("button", { name: "From an issue" }).click();
    await launcher.getByRole("button", { name: /#1 Launcher fixture 1/ }).click();
    await expect(launcher.getByText("Fixture description")).toBeVisible();
    expect(fixture.counts().mutations).toBe(0);
    await launcher.getByRole("button", { name: "Start session", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/code/${state.sessions.long}`));
    expect(fixture.counts().mutations).toBe(1);
  });

  test("New session starts from a prompt on the default host", async ({
    page,
    api,
    state,
  }, info) => {
    const { workspaces } = await api("GET", `/api/projects/${state.projectId}`);
    const main = workspaces.find(
      (w: { hostId: string; provenance: string }) =>
        w.hostId === state.pty.hostId && w.provenance === "main",
    );
    await page.goto("/code");
    await page.getByTestId("new-session").click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    const prompt = dialog.getByLabel("What should Pi do?");
    // The project's default host, in its main checkout.
    await expect(dialog.getByLabel("Host", { exact: true })).toHaveValue(state.pty.hostId);
    await expect(dialog.getByLabel("Workspace")).toHaveValue(main.id);
    await expect(prompt).toBeFocused();
    // A worktree that already has a session: ask for another one explicitly.
    await dialog.getByLabel("Workspace").selectOption(state.pty.release.workspaceId);
    await dialog.getByTestId("another-session").check();
    await prompt.focus();
    await expect(dialog.getByTestId("new-session-summary")).toContainText(state.pty.hostName);
    const text = `Say hello ${uid(info)}`;
    await prompt.fill(text);
    const req = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/api/sessions"),
    );
    await page.keyboard.press("ControlOrMeta+Enter");
    const body = (await req).postDataJSON();
    expect(body.workspace).toEqual({ existingId: state.pty.release.workspaceId });
    expect(body.prompt).toBe(text);
    await expect(page).toHaveURL(/\/code\/ses_/);
    await expect(page.getByTestId("transcript").getByText(`Received: ${text}`)).toBeVisible({
      timeout: 30_000,
    });
  });

  test("New session opens the branch's existing session", async ({ page, state }) => {
    await page.goto("/code");
    await page.getByTestId("new-session").click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByLabel("Workspace").selectOption(state.pty.release.workspaceId);
    await expect(dialog.getByText("This branch already has a session")).toBeVisible();
    // The prompt waits in that session's message box instead of starting anything.
    await dialog.getByLabel("What should Pi do?").fill("Carry this over");
    let created = false;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/sessions")) created = true;
    });
    await dialog.getByRole("button", { name: "Open session" }).click();
    await expect(page).toHaveURL(/\/code\/ses_/);
    await expect(page.getByLabel("Message to Pi")).toHaveValue("Carry this over");
    expect(created).toBe(false);
  });

  test("sessions in a branch are independent rows", async ({ page, api, state }, info) => {
    const branch = `nest-${uid(info)}`;
    const first = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      hostId: state.hostId,
      branch,
      title: `First ${branch}`,
    });
    // The second session joins the worktree the first one created.
    await poll("the first session's worktree", async () => {
      const s = await api("GET", `/api/sessions/${first.session.id}`);
      return s.workspaceId && s.runtime === "idle";
    });
    const second = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      hostId: state.hostId,
      branch,
      title: `Second ${branch}`,
      another: true,
    });
    await page.goto(`/code/${first.session.id}`);
    const row = rowOf(page, first.session.id);
    await expect(row).toBeVisible();
    const sibling = rowOf(page, second.session.id);
    await expect(sibling).toBeVisible();
    expect(
      Math.abs((await row.boundingBox())!.x - (await sibling.boundingBox())!.x),
    ).toBeLessThanOrEqual(1);
    await sibling.click();
    await expect(page).toHaveURL(new RegExp(`/code/${second.session.id}$`));
    await expect(sibling).toHaveAttribute("aria-current", "page");
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/code/${first.session.id}$`));
  });

  test("New worktree suggests a branch from the prompt", async ({ page }) => {
    await page.goto("/code");
    await page.getByTestId("new-session").click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByLabel("What should Pi do?").fill("Fix the login retry bug now please");
    await dialog.getByLabel("Workspace").selectOption({ label: "New worktree…" });
    const branch = dialog.getByLabel("Branch", { exact: true });
    await expect(branch).toHaveValue(/^fix-the-login-retry-bug(-\d+)?$/);
    await expect(dialog.getByTestId("new-session-summary")).toContainText(
      "New worktree fix-the-login-retry-bug",
    );
    await branch.fill("bad branch");
    await expect(dialog.getByRole("status")).toContainText("Branch names cannot contain spaces.");
    await expect(dialog.getByRole("button", { name: "Start session" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Use suggested name" }).click();
    await expect(dialog.getByRole("button", { name: "Start session" })).toBeEnabled();
    await page.keyboard.press("Escape");
  });

  test("New session from the open session's project preselects the project", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await page.getByTestId("host-filter").click();
    await page.getByRole("menuitem", { name: "New session in Demo project" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    const project = dialog.getByLabel("Project");
    await expect(project).toBeVisible();
    // Other specs can add enough projects to switch to the searchable picker.
    if (await project.evaluate((el) => el.tagName === "SELECT")) {
      await expect(project).toHaveValue(state.projectId);
    } else {
      await expect(project).toHaveAccessibleName(`Project: ${state.projectName}`);
      await project.click();
      const selected = page
        .getByRole("listbox", { name: "Projects", exact: true })
        .getByRole("option", { selected: true });
      await expect(selected).toBeVisible();
      await expect(selected).toHaveAttribute("id", new RegExp(`-opt-${state.projectId}$`));
    }
  });

  test("the list explains a scope that hides the open session", async ({
    page,
    api,
    state,
  }, info) => {
    const v = await api("POST", "/api/scopes", {
      name: `pins-${uid(info)}`,
      mode: "pinned",
    });
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("conversation")).toBeVisible();
    const nav = page.getByTestId("navigator");
    await chooseInList(page, v.name);
    await expect(nav.getByText(/^No (active )?sessions in pins-/)).toBeVisible();
    await expect(nav.getByTestId("row-outside")).toContainText("Not in pins-");
    await expect(nav.getByText("This scope holds only sessions you pin.")).toBeVisible();
    // The empty state comes first, then the open session it keeps.
    const emptyY = (await nav.getByText("This scope holds only sessions you pin.").boundingBox())!
      .y;
    const keptY = (await nav.getByRole("list", { name: "Open session" }).boundingBox())!.y;
    expect(keptY).toBeGreaterThan(emptyY);

    await nav.getByTestId("host-filter").click();
    const edit = page.getByRole("menuitem", { name: /^Edit scope…/ });
    await expect(edit).toContainText("Only sessions you pin");
    await edit.click();
    const dialog = page.getByRole("dialog", { name: "Edit scope" });
    const about = dialog.getByTestId("scope-about");
    await expect(about).toContainText("Contains");
    await expect(about).toContainText("Mirrored in");
    await expect(about).toContainText("No client.");
    await expect(dialog.getByRole("radio", { name: /^Pins only/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await api("DELETE", `/api/scopes/${v.id}`);
  });
});
