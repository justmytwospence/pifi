/**
 * The daily loop on the interactive (PTY) host: a notification opens the request, one tap
 * answers it and Pi continues; finding, starting and reviewing work. Service workers are blocked
 * here, so a notification is its URL; real delivery is checked on a device.
 */
import type { Locator, Page, TestInfo, WebSocketRoute } from "@playwright/test";
import {
  type Api,
  createPtySession,
  expect,
  isMobile,
  outcomes,
  pendingRequest,
  poll,
  test,
  uid,
} from "./support";

const DEPLOY = "Allow this change to the deployment script?";
const FOLLOW_UP = "Allow the follow-up restart?";
const BLOCK_NOTE = "Why block this change?";
const RUNNING = "Rollout is running";
const PLAN = "Implement this plan?";

const notification = (sessionId: string, interactionId: string) =>
  `/code/${sessionId}?interaction=${interactionId}`;

const press = (info: TestInfo, target: Locator) => (isMobile(info) ? target.tap() : target.click());

const visible = (target: Locator) => target.filter({ visible: true });

// Only the isolated mock stack: no real projects, session text or credentials in CI images.
async function capture(page: Page, info: TestInfo, view: string) {
  const dir = process.env.PIFI_JOURNEY_SCREENSHOTS;
  if (!dir) return;
  await page.screenshot({
    path: `${dir}/${info.project.name}-${view}.png`,
    animations: "disabled",
  });
}

const request = (page: Page, title: string) =>
  visible(page.getByTestId("interaction-card")).filter({ hasText: title });

const transcript = (page: Page, text: string | RegExp) =>
  page.getByTestId("transcript").getByText(text).first();

const steps = (...args: Parameters<typeof outcomes>) =>
  outcomes(...args).map((o) => `${o.step}:${o.outcome}`);

/** A terminal session waiting on the fixture's first decision. */
async function waitingSession(
  api: Api,
  state: Parameters<typeof createPtySession>[1],
  run: string,
  kind: "ROLLOUT" | "SUCCESSOR" = "ROLLOUT",
) {
  const { id } = await createPtySession(
    api,
    state,
    `Waiting ${run}`,
    `PORTABLE-${kind}:${run}`,
    (s) => s.runtime === "waiting_input",
  );
  return { id, interaction: await pendingRequest(api, id, DEPLOY) };
}

test.describe("daily loop", { tag: "@smoke" }, () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("a notification opens the request; approving continues Pi, which can be stopped", async ({
    page,
    state,
    api,
  }, info) => {
    const run = `approve-${uid(info)}`;
    const { id, interaction } = await waitingSession(api, state, run);
    await page.goto(notification(id, interaction.id));

    // The one actionable form is in front, with the real command.
    const card = request(page, DEPLOY);
    await expect(card).toContainText(`./deploy.sh --release ${run}`);
    await capture(page, info, "approval");
    await expect(visible(page.getByTestId("interaction-card"))).toHaveCount(1);
    expect(outcomes(state, run)).toEqual([]);

    await press(info, card.getByRole("button", { name: "Approve", exact: true }));
    await expect(request(page, RUNNING)).toBeVisible();
    expect(steps(state, run)).toEqual(["decision:approved"]);

    // Progress is plain setWidget text, listed with the session's other tools.
    await press(info, visible(page.getByRole("button", { name: /^Tools/ })).first());
    const widget = page
      .getByRole("button", { name: "rollout", exact: true })
      .or(page.getByRole("tab", { name: "rollout", exact: true }))
      .or(page.getByRole("link", { name: "rollout", exact: true }));
    await press(info, visible(widget).first());
    await expect(visible(page.getByText(/Step [1-4] of 5/)).first()).toBeVisible();

    await page.goto(`/code/${id}`);
    await press(info, request(page, RUNNING).getByRole("button", { name: "Stop rollout" }));
    await expect(transcript(page, "Rollout result: Rollout stopped.")).toBeVisible({
      timeout: 30_000,
    });
    expect(steps(state, run)).toEqual(["decision:approved", "rollout:stopped"]);
    await expect(visible(page.getByRole("button", { name: "Stop rollout" }))).toHaveCount(0);
  });

  test("a plan's questions stay in view, and only Submit approves it", async ({
    page,
    state,
    api,
  }, info) => {
    const run = `plan-${uid(info)}`;
    const { id } = await createPtySession(
      api,
      state,
      `Waiting ${run}`,
      `PORTABLE-PLAN:${run}`,
      (s) => s.runtime === "waiting_input",
    );
    const { id: interactionId } = await pendingRequest(api, id, PLAN);
    await page.goto(notification(id, interactionId));

    const card = request(page, PLAN);
    const button = (name: string) => card.getByRole("button", { name, exact: true });
    const answers = card.getByTestId("form-viewport");
    const showAnswers = button("Show answers");
    await expect(answers.or(showAnswers).filter({ visible: true }).first()).toBeVisible();
    if (await showAnswers.isVisible()) {
      await capture(page, info, "plan-document");
      await press(info, showAnswers);
    } else {
      const body = card.getByTestId("request-body");
      expect((await body.boundingBox())!.height).toBeGreaterThanOrEqual(150);
      await expect(body).toContainText("End of plan.");
    }
    /** The question's label and last option are inside its box, and the page never moved. */
    const inView = async (label: string) => {
      await expect(answers.getByText(label, { exact: false }).first()).toBeVisible();
      const m = await answers.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const rows = [...el.querySelectorAll("legend, label")].map((r) =>
          r.getBoundingClientRect(),
        );
        const footer = el.parentElement!.lastElementChild!.getBoundingClientRect();
        const scrolled: string[] = [];
        for (let p = el.parentElement; p; p = p.parentElement)
          if (p.scrollTop !== 0) scrolled.push(p.className);
        return {
          fits: el.scrollHeight <= el.clientHeight + 1,
          top: rows[0]!.top - box.top,
          below: rows.at(-1)!.bottom - box.bottom,
          footerOver: footer.top - box.bottom,
          footerEnd: footer.bottom - innerHeight,
          tall: box.height,
          scrolled,
        };
      });
      expect(m.scrolled).toEqual([]);
      expect(m.top).toBeGreaterThanOrEqual(-1);
      expect(m.footerOver).toBeGreaterThanOrEqual(-1);
      expect(m.footerEnd).toBeLessThanOrEqual(0);
      expect(m.tall).toBeGreaterThan(40);
      if (m.fits) expect(m.below).toBeLessThanOrEqual(1);
    };
    await inView("Model");
    await press(info, button("Next"));
    await inView("Effort");
    await capture(page, info, "plan-effort");
    await answers.locator("label").filter({ hasText: "xhigh" }).click();
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    await press(info, button("Next"));
    await inView("Context");
    await press(info, button("Next"));
    await inView(PLAN);

    // Nothing is chosen for the reader, and Submit says so.
    await press(info, button("Submit"));
    await expect(card.getByRole("alert")).toBeVisible();
    await answers.locator("label").filter({ hasText: "Implement this plan" }).click();
    await capture(page, info, "plan-action");
    // Back and Next again with Implement chosen: moving between questions sends nothing.
    await press(info, button("Back"));
    await inView("Context");
    await press(info, button("Next"));
    await inView(PLAN);
    await page.waitForTimeout(500);
    expect(outcomes(state, run)).toEqual([]);

    // Away and back keeps the answers.
    await press(info, visible(page.getByRole("button", { name: "View conversation" })));
    await press(info, visible(page.getByRole("button", { name: "Respond", exact: true })));
    if (await showAnswers.isVisible()) await press(info, showAnswers);
    await inView(PLAN);
    await press(info, button("Submit"));
    await expect(transcript(page, "Result: Plan: implement.")).toBeInViewport({ timeout: 30_000 });
    expect(outcomes(state, run)).toEqual([
      expect.objectContaining({
        step: "plan",
        outcome: "implement",
        values: expect.objectContaining({ model: "m0", effort_m0: "xhigh", context_m0: "keep" }),
      }),
    ]);
    await capture(page, info, "plan-after");

    // The conversation is where it was, and takes the next message.
    await expect(visible(page.getByRole("button", { name: /^Tools/ })).first()).toBeInViewport();
    const box = visible(page.getByRole("textbox", { name: "Message to Pi" }));
    await expect(box).toBeInViewport();
    await box.fill(`next ${run}`);
    await press(info, page.getByRole("button", { name: "Send", exact: true }));
    await expect(transcript(page, `Received: next ${run}`)).toBeInViewport({ timeout: 30_000 });
  });

  test("commands, output and tables are colored, readable and stay in their column", async ({
    page,
    state,
    api,
  }, info) => {
    const { id } = await createPtySession(
      api,
      state,
      `Samples ${uid(info)}`,
      "CODE-SAMPLES please",
    );
    await page.goto(`/code/${id}`);
    await expect(transcript(page, "Check finished.")).toBeVisible({ timeout: 30_000 });
    const scroller = page.getByTestId("transcript");
    // The turn is folded into one line: open it, so that what is measured is on screen.
    const work = scroller.getByTestId("work-row").locator("> summary");
    if ((await work.count()) > 0) await press(info, work.first());
    // More than one color in what the eye reads as code: computed, whatever the theme.
    const colors = (text: string) =>
      scroller
        .locator(".pifi-code")
        .filter({ hasText: text })
        .first()
        .evaluate(
          (el) =>
            new Set(
              [...el.querySelectorAll("code span[style]")].map((s) => getComputedStyle(s).color),
            ).size,
        );
    await expect.poll(() => colors("def total")).toBeGreaterThan(1);
    await expect.poll(() => colors("int main")).toBeGreaterThan(1);

    const tables = scroller.getByTestId("horizontal-overflow");
    await expect(tables).toHaveCount(2);
    const overflow = (i: number) => tables.nth(i).evaluate((e) => e.scrollWidth - e.clientWidth);
    // Prose wraps; only the table that cannot fit scrolls, inside its own box.
    expect(await overflow(0)).toBeLessThanOrEqual(1);
    if (isMobile(info)) {
      await expect(tables.nth(1)).toHaveAttribute("data-overflow-end", "true");
      await tables.nth(1).evaluate((e) => {
        e.scrollLeft = e.scrollWidth;
      });
      await expect(tables.nth(1)).toHaveAttribute("data-overflow-end", "false");
      await expect(tables.nth(1)).toHaveAttribute("data-overflow-start", "true");
    }
    expect(await scroller.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);

    await tables.first().scrollIntoViewIfNeeded();
    await capture(page, info, "tables");
    const row = visible(page.getByTestId("tool-row")).first();
    await press(info, row.getByRole("button").first());
    const command = visible(page.locator(".pifi-code").filter({ hasText: "enumerate" })).first();
    await expect
      .poll(() =>
        command.evaluate(
          (el) =>
            new Set(
              [...el.querySelectorAll("code span[style]")].map((s) => getComputedStyle(s).color),
            ).size,
        ),
      )
      .toBeGreaterThan(2);
    await capture(page, info, "code");
    await page.emulateMedia({ colorScheme: "dark" });
    await capture(page, info, "code-dark");
  });

  test("blocking with a note runs nothing and tells Pi why", async ({ page, state, api }, info) => {
    const run = `block-${uid(info)}`;
    const { id, interaction } = await waitingSession(api, state, run);
    await page.goto(notification(id, interaction.id));

    await press(info, request(page, DEPLOY).getByRole("button", { name: "Block", exact: true }));
    const note = request(page, BLOCK_NOTE);
    await note.getByRole("textbox", { name: "Note" }).fill(`Not before the backup ${run}`);
    await press(info, note.getByRole("button", { name: "Send note" }));

    await expect(
      transcript(page, `Rollout result: Blocked: Not before the backup ${run}`),
    ).toBeVisible({ timeout: 30_000 });
    expect(outcomes(state, run)).toEqual([
      { id: run, step: "decision", outcome: "blocked", note: `Not before the backup ${run}` },
    ]);
    await expect(request(page, RUNNING)).toHaveCount(0);
  });

  test("a link another device already answered cannot approve the next request", async ({
    page,
    browser,
    signIn,
    state,
    api,
  }, info) => {
    const run = `stale-${uid(info)}`;
    const { id, interaction } = await waitingSession(api, state, run, "SUCCESSOR");

    const context = await browser.newContext({ baseURL: state.baseURL, serviceWorkers: "block" });
    const other = await context.newPage();
    await signIn(other);
    await other.goto(notification(id, interaction.id));
    await request(other, DEPLOY).getByRole("button", { name: "Approve", exact: true }).click();
    await pendingRequest(api, id, FOLLOW_UP);
    await context.close();

    await page.goto(notification(id, interaction.id));
    await expect(visible(page.getByText("This request is no longer waiting"))).toBeVisible();
    await expect(visible(page.getByRole("button", { name: "Approve", exact: true }))).toHaveCount(
      0,
    );
    expect(steps(state, run)).toEqual(["decision:approved"]);

    const current = page
      .getByRole("button", { name: "View current request" })
      .or(page.getByRole("link", { name: "View current request" }));
    await press(info, visible(current));
    const next = request(page, FOLLOW_UP);
    await expect(next).toContainText(`./deploy.sh --restart ${run}`);
    expect(steps(state, run)).toEqual(["decision:approved"]);

    await press(info, next.getByRole("button", { name: "Approve", exact: true }));
    await expect(transcript(page, "Rollout result: Decisions: approved, approved.")).toBeVisible({
      timeout: 30_000,
    });
    expect(steps(state, run)).toEqual(["decision:approved", "second:approved"]);
  });

  test("an existing worktree opens as it is; New session starts in a terminal", async ({
    page,
    state,
    api,
  }, info) => {
    const sessionsIn = async (workspaceId: string) =>
      (await api<any[]>("GET", `/api/sessions?projectId=${state.projectId}`))
        .filter((s) => s.workspaceId === workspaceId)
        .map((s) => s.id);
    const before = await sessionsIn(state.rpcRelease.workspaceId);

    await page.goto("/projects");
    await press(info, page.getByRole("link", { name: new RegExp(`^${state.projectName}`) }));
    // The same branch name on two machines: the row under this host, never the other one's.
    const host = page.getByRole("region", { name: new RegExp(`^${state.hostName} `) });
    await expect(host.getByRole("link", { name: state.releaseBranch, exact: true })).toBeVisible();
    await capture(page, info, "project");
    await press(info, host.getByRole("link", { name: state.rpcRelease.title, exact: true }));
    await expect(page).toHaveURL(new RegExp(`/code/${state.rpcRelease.sessionId}$`));
    expect(await sessionsIn(state.rpcRelease.workspaceId)).toEqual(before);

    await page.goto(`/projects/${state.projectId}`);
    await press(
      info,
      page.locator("#main").getByRole("button", { name: "New session", exact: true }),
    );
    // Without a choice, a launch is on the interactive host.
    const where = page.getByRole("group", { name: "Where", exact: true });
    await expect(where.getByLabel("Host", { exact: true })).toHaveValue(state.pty.hostId);
    await where
      .getByLabel("Workspace", { exact: true })
      .selectOption(state.pty.release.workspaceId);
    await expect(page.getByRole("button", { name: "Open session", exact: true })).toBeVisible();
    await page.getByLabel("Start another session in this branch").check();
    const prompt = `Started on purpose ${uid(info)}`;
    await page.getByLabel(/^What should Pi do\?/).fill(prompt);
    await press(info, page.getByRole("button", { name: "Start session", exact: true }));

    await expect(page).toHaveURL(
      (url) =>
        /^\/code\/ses_[^/]+$/.test(url.pathname) &&
        !url.pathname.endsWith(state.pty.release.sessionId),
    );
    const created = new URL(page.url()).pathname.split("/").pop()!;
    await poll("the new session in a terminal", async () => {
      const s = await api("GET", `/api/sessions/${created}`);
      return (
        s.hostId === state.pty.hostId &&
        s.workspaceId === state.pty.release.workspaceId &&
        s.terminal === true
      );
    });
    await expect(transcript(page, `Received: ${prompt}`)).toBeVisible({ timeout: 30_000 });
  });

  test("Sessions leads with the question, and search opens the session in one tap", async ({
    page,
    state,
    api,
  }, info) => {
    const run = `find-${uid(info)}`;
    const { id, interaction } = await waitingSession(api, state, run);
    await page.goto("/code");

    const needs = page
      .getByTestId("session-group")
      .filter({ has: page.getByRole("heading", { name: /^Needs you/ }) });
    const row = needs.getByTestId("session-row").filter({ hasText: `Waiting ${run}` });
    await expect(row).toContainText(DEPLOY);
    await capture(page, info, "sessions");

    const search = page.getByRole("searchbox", { name: "Search sessions" });
    if (!(await search.isVisible())) await press(info, page.getByTestId("toggle-search"));
    await search.fill(`Waiting ${run}`);
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    await press(info, page.getByTestId("session-row"));
    await expect(page).toHaveURL(new RegExp(`/code/${id}(\\?|$)`));
    await expect(request(page, DEPLOY)).toBeVisible();
    expect(outcomes(state, run)).toEqual([]);

    // Leave nothing waiting for the other tests.
    await api("POST", `/api/interactions/${interaction.id}/answer`, {
      revision: interaction.revision,
      response: { kind: "cancel" },
    });
    await expect(transcript(page, "Rollout result: Not approved.")).toBeVisible({
      timeout: 30_000,
    });
    expect(steps(state, run)).toEqual(["decision:cancelled"]);
  });

  test("Pi's edit is reviewed and a comment sent back", async ({ page, state, api }, info) => {
    const run = `review-${uid(info)}`;
    const { id } = await createPtySession(api, state, `Review ${run}`, `E2E-EDIT:${run}`);
    const prompts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === `/api/sessions/${id}/prompt`)
        prompts.push(r.postDataJSON().text);
    });
    await page.goto(`/code/${id}`);

    await press(info, visible(page.getByRole("button", { name: /^Changes/ })).first());
    await press(
      info,
      visible(page.getByRole("button", { name: new RegExp(`${run}\\.md`) })).first(),
    );
    await press(info, visible(page.getByRole("button", { name: "Comment on line 1" })).first());
    const dialog = page.getByRole("dialog", { name: "Add review comment" });
    await dialog.getByRole("textbox").fill(`Name the release ${run}`);
    await press(info, dialog.getByRole("button", { name: "Add comment" }));
    await expect(dialog).toHaveCount(0);

    const send = visible(page.getByRole("button", { name: "Send as one follow-up" }));
    // A phone's full-screen diff may keep the send action on the list behind it.
    if ((await send.count()) === 0)
      await press(info, page.getByRole("button", { name: "Back to changed files" }));
    await press(info, send.first());
    await expect(page.getByText("Review comments sent as one follow-up.")).toBeVisible();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(`${run}.md:1`);
    expect(prompts[0]).toContain(`Name the release ${run}`);
    await poll("Pi's reply to the review", async () =>
      (await api("GET", `/api/sessions/${id}`)).lastAssistantText?.startsWith("Received:"),
    );
  });

  test("a draft survives turning the screen", async ({ page, state, api }, info) => {
    const run = `rotate-${uid(info)}`;
    const { id } = await createPtySession(api, state, `Rotate ${run}`, "hello rotation");
    await page.goto(`/code/${id}`);
    const draft = page.getByTestId("composer").getByRole("textbox", { name: "Message to Pi" });
    const text = `Keep this unsent ${run}`;
    await draft.fill(text);

    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: height, height: width });
    await expect(visible(draft)).toHaveValue(text);
    await page.setViewportSize({ width, height });
    await expect(visible(draft)).toHaveValue(text);
  });

  test("a question is still answerable after reconnecting", async ({ page, state, api }, info) => {
    const run = `reconnect-${uid(info)}`;
    const { id, interaction } = await waitingSession(api, state, run, "SUCCESSOR");
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/ws\/client/, (socket) => {
      socket.connectToServer();
      sockets.push(socket);
    });
    await page.goto(notification(id, interaction.id));
    await expect(request(page, DEPLOY)).toBeVisible();

    const connected = sockets.length;
    await sockets.at(-1)!.close();
    await expect.poll(() => sockets.length, { timeout: 30_000 }).toBeGreaterThan(connected);
    await expect(request(page, DEPLOY)).toBeVisible();
    expect(outcomes(state, run)).toEqual([]);

    await press(info, request(page, DEPLOY).getByRole("button", { name: "Approve", exact: true }));
    await press(info, request(page, FOLLOW_UP).getByRole("button", { name: "Block", exact: true }));
    await expect(transcript(page, "Rollout result: Decisions: approved, blocked.")).toBeVisible({
      timeout: 30_000,
    });
    expect(steps(state, run)).toEqual(["decision:approved", "second:blocked"]);
  });
});
