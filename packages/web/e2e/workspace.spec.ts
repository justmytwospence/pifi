import type { Page } from "@playwright/test";
import { createSession, expect, test, uid, viewportOf } from "./support";

/** Open a session the way a person does: its row in the navigator (no page load). */
async function select(page: Page, sessionId: string) {
  await page
    .getByTestId("navigator")
    .locator(`a[href="/code/${encodeURIComponent(sessionId)}"]`)
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/code/${sessionId}$`));
}

/** The workspace contract (docs/spec.md, "The workspace contract"), journey by journey. */

async function openWideFile(page: Page, sessionId: string) {
  await page.goto(`/code/${sessionId}`);
  const inspector = page.getByTestId("inspector");
  await inspector.getByRole("tab", { name: /Files/ }).click();
  const tree = inspector.getByRole("tree", { name: "Workspace files" });
  await tree.getByRole("treeitem", { name: /^src/ }).click();
  await tree.getByRole("treeitem", { name: /wide\.ts/ }).click();
  return { inspector, tree, viewer: page.getByTestId("document-view") };
}

test.describe("workspace", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("a file opens beside the conversation and returns to it @smoke", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    const { tree, viewer } = await openWideFile(page, state.sessions.long);
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    // Both readable at once: the chat, the document and the tree it came from.
    const conversation = page.getByTestId("conversation");
    await expect(conversation.getByTestId("transcript")).toBeVisible();
    await expect(conversation.getByTestId("composer")).toBeVisible();
    await expect(tree).toBeVisible();
    const convBox = (await conversation.boundingBox())!;
    const viewBox = (await viewer.boundingBox())!;
    expect(viewBox.x).toBeGreaterThanOrEqual(convBox.x + convBox.width);
    expect(convBox.width).toBeGreaterThanOrEqual(420);

    // Focus document hides only the tree; the document keeps its place.
    await page.getByRole("button", { name: "Focus document" }).click();
    await expect(tree).toBeHidden();
    await expect(viewer).toBeVisible();
    await page.getByRole("button", { name: "Focus document" }).click();
    await expect(tree).toBeVisible();

    // Document in main pane: the older placement, the chat one tab away; and back.
    await page.getByRole("button", { name: "Document in main pane" }).click();
    await expect(conversation.getByTestId("document-view")).toBeVisible();
    await expect(conversation.getByTestId("transcript")).toBeHidden();
    await page.getByRole("button", { name: "Show beside the chat" }).click();
    await expect(conversation.getByTestId("transcript")).toBeVisible();
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();

    // The Chat tab closes the view and hands the composer the focus.
    await page.getByRole("tab", { name: "Chat" }).click();
    await expect(viewer).toBeHidden();
    await expect(conversation.getByTestId("composer").locator("textarea")).toBeFocused();
  });

  test("maximize belongs to one session", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    const { viewer } = await openWideFile(page, state.sessions.long);
    await expect(viewer).toBeVisible();
    await page.getByRole("button", { name: "Maximize viewer" }).click();
    await expect(page.getByTestId("navigator")).toBeHidden();
    // Another branch keeps its list (reached by an in-app link while the list is hidden).
    await page.evaluate((id) => {
      history.pushState(null, "", `/code/${id}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, state.sessions.question);
    await expect(page.getByTestId("navigator")).toBeVisible();
    await select(page, state.sessions.long);
    await expect(page.getByTestId("navigator")).toBeHidden();
    await page.getByRole("button", { name: "Restore panes" }).click();
    await expect(page.getByTestId("navigator")).toBeVisible();
  });

  test("the inspector tab is remembered per session", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = page.getByTestId("inspector");
    await inspector.getByRole("tab", { name: /History/ }).click();
    await select(page, state.sessions.question);
    await expect(inspector.getByRole("tab", { name: /Changes/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await select(page, state.sessions.long);
    await expect(inspector.getByRole("tab", { name: /History/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("a run's steps open in the reader and close back to the transcript", async ({
    page,
    state,
    api,
  }, info) => {
    test.skip(viewportOf(info) === "mobile", "Desktop and compact");
    const id = await createSession(
      api,
      state,
      `Steps ${uid(info)}`,
      "TOOL-ROWS check",
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    await page.goto(`/code/${id}`);
    const transcript = page.getByTestId("transcript");
    const work = transcript.getByTestId("work-row").first();
    await work.getByRole("button", { name: "Inspect steps" }).click();
    const steps = page.getByTestId("steps-view");
    await expect(steps).toBeVisible();
    await expect(steps.getByTestId("tool-row").first()).toContainText("echo tool-rows-out");
    // The folded line stays closed while the reader shows it: each control exists once.
    await expect(transcript.getByTestId("tool-row")).toHaveCount(0);
    if (viewportOf(info) === "desktop") await expect(transcript).toBeVisible();
    await steps.getByRole("button", { name: "Close steps" }).click();
    await expect(steps).toHaveCount(0);
    await expect(work.getByRole("button", { name: "Inspect steps" })).toBeVisible();
  });

  test("compact shows one secondary view at a time", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "compact", "Compact only");
    await page.goto(`/code/${state.sessions.long}`);
    // No room beside: the inspector is a drawer and a document takes the chat's place.
    await expect(page.getByTestId("inspector")).toHaveCount(0);
    await expect(page.getByTestId("conversation").getByTestId("transcript")).toBeVisible();
  });

  test("the start screen begins work when there is no session to show", async ({ page }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    await page.goto("/code");
    await page.evaluate(() => {
      const raw = localStorage.getItem("pifi:prefs");
      if (!raw) return;
      const prefs = JSON.parse(raw);
      prefs.state.lastSessionId = null;
      localStorage.setItem("pifi:prefs", JSON.stringify(prefs));
    });
    await page.goto("/code");
    const start = page.getByRole("region", { name: "New session" });
    await expect(start.getByLabel("What should Pi do?", { exact: false })).toBeVisible();
    // Shown unasked, it takes no focus from the list.
    await expect(start.getByLabel("What should Pi do?", { exact: false })).not.toBeFocused();
    await start.getByRole("button", { name: "Close" }).click();
    await expect(page.getByText("Select a session")).toBeVisible();
  });

  test("opening a session reads its transcript once, with no serial wait", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByTestId("transcript")).toBeVisible();
    const reads: string[] = [];
    await page.route("**/api/sessions/*/transcript*", async (route) => {
      reads.push(new URL(route.request().url()).pathname);
      await route.continue();
    });
    await select(page, state.sessions.question);
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    // One read, for the session opened, started by the open itself; none for any other.
    expect(reads).toEqual([`/api/sessions/${state.sessions.question}/transcript`]);
    await expect(page.getByTestId("transcript")).toBeVisible();
    // A revisit with its transcript fresh reads nothing.
    reads.length = 0;
    await select(page, state.sessions.long);
    await select(page, state.sessions.question);
    await expect(page.getByTestId("transcript")).toBeVisible();
    expect(reads).toEqual([]);
  });

  test("another runtime's sessions show read-only and open where they run", async ({
    page,
    state,
  }, info) => {
    const feed = {
      hostId: "hst_e2e",
      sourceId: "roam",
      label: "Pi Roam",
      origin: "https://roam.example.com",
      arrivalPrefix: "/at/w/",
      generatedAt: Date.now(),
      partial: false,
      rows: [
        {
          id: "ws_wait",
          title: "Plan the garden",
          status: "working",
          touchedAt: Date.now(),
          waiting: 1,
        },
        {
          id: "ws_busy",
          title: "Reading list",
          status: "working",
          touchedAt: Date.now(),
          waiting: 0,
        },
      ],
    };
    let present = true;
    await page.route("**/api/session-feeds", (route) =>
      route.fulfill({ json: { feeds: present ? [feed] : [] } }),
    );
    await page.goto(viewportOf(info) === "mobile" ? "/code" : `/code/${state.sessions.long}`);
    const rows = page.getByTestId("feed-row");
    await expect(rows.filter({ hasText: "Plan the garden" })).toBeVisible();
    await expect(rows.filter({ hasText: "Plan the garden" })).toContainText(
      "1 request waiting on you",
    );
    // Busy is never waiting on you.
    await expect(rows.filter({ hasText: "Reading list" })).not.toContainText("waiting on you");
    await rows.filter({ hasText: "Plan the garden" }).click();
    await expect(page).toHaveURL(/\/code\/external\/hst_e2e\/roam\/ws_wait$/);
    const open = page.getByTestId("feed-open");
    await expect(open).toHaveAttribute("href", "https://roam.example.com/at/w/ws_wait");
    await expect(open).toHaveAttribute("rel", "noopener noreferrer");
    // Attention lists it once, read-only.
    await page.goto("/attention");
    await expect(page.getByTestId("feed-attention").getByTestId("feed-row")).toHaveCount(1);
    // Gone from the source: the detail says so instead of keeping stale actions.
    present = false;
    await page.goto("/code/external/hst_e2e/roam/ws_wait");
    await expect(page.getByText("Source unavailable")).toBeVisible();
  });
});
