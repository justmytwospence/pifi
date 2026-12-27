import type { Page } from "@playwright/test";
import { createSession, expect, test, uid, viewportOf } from "./support";

/** Open a session the way a person does: its row in the navigator (no page load). */
async function select(page: Page, sessionId: string) {
  await page
    .getByTestId("navigator")
    .locator(`[data-testid="session-row"][href^="/code/${encodeURIComponent(sessionId)}"]`)
    .click();
  // A waiting session's row leads to its request.
  await expect(page).toHaveURL(new RegExp(`/code/${sessionId}(\\?interaction=[^&]+)?$`));
}

/** One of the session's views, from the header's Tools list. */
async function openTool(page: Page, name: string) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByTestId("tools")
    .getByRole("button", { name: new RegExp(`^${name}\\b`) })
    .click();
  return page.getByTestId("inspector");
}

/** The workspace contract (docs/spec.md, "The workspace contract"), journey by journey. */

async function openWideFile(page: Page, sessionId: string) {
  await page.goto(`/code/${sessionId}`);
  const inspector = await openTool(page, "Files");
  const tree = inspector.getByRole("tree", { name: "Workspace files" });
  await tree.getByRole("treeitem", { name: /^src/ }).click();
  await tree.getByRole("treeitem", { name: /wide\.ts/ }).click();
  return { inspector, tree, viewer: page.getByTestId("document-view") };
}

test.describe("workspace", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("Files and Changes stay open together while a file is read @smoke", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openTool(page, "Files");
    await page
      .getByTestId("conversation")
      .getByRole("button", { name: /^Changes/ })
      .click();
    const tree = inspector.getByRole("tree", { name: "Workspace files" });
    const changes = inspector.getByRole("list", { name: "Changed files" });
    await expect(tree).toBeInViewport({ ratio: 0.3 });
    await expect(changes).toBeInViewport({ ratio: 0.3 });
    // The rest of the list is still there, and the chat beside it.
    await expect(
      page.getByTestId("tools").getByRole("button", { name: /^History/ }),
    ).toBeInViewport();
    await expect(page.getByTestId("transcript")).toBeVisible();
    const sidebar = page.getByRole("complementary", { name: "Tools" });
    if (process.env.PIFI_JOURNEY_SCREENSHOTS)
      await page.screenshot({
        path: `${process.env.PIFI_JOURNEY_SCREENSHOTS}/${info.project.name}-sidebar.png`,
      });

    // A file is read in the main area; neither view goes away.
    await tree.getByRole("treeitem", { name: /^src/ }).click();
    await tree.getByRole("treeitem", { name: /wide\.ts/ }).click();
    await expect(page.getByTestId("document-view")).toBeVisible();
    await expect(tree).toBeVisible();
    await expect(changes).toBeVisible();

    // Resized by keyboard, closed one at a time, and as it was after another session.
    const handle = inspector.getByRole("separator", { name: "Resize Files" });
    const before = Number(await handle.getAttribute("aria-valuenow"));
    await handle.focus();
    await page.keyboard.press("ArrowUp");
    await expect(handle).toHaveAttribute("aria-valuenow", String(before - 16));
    await inspector.getByRole("button", { name: /^Changes/, expanded: true }).click();
    await expect(changes).toBeHidden();
    await expect(tree).toBeVisible();
    await select(page, state.rpcRelease.sessionId);
    await expect(sidebar).toHaveCount(0);
    await select(page, state.sessions.long);
    await expect(tree.getByRole("treeitem", { name: /wide\.ts/ })).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", String(before - 16));
    await page.getByRole("button", { name: "Close sidebar" }).click();
    await expect(sidebar).toHaveCount(0);
  });

  test("a file opens beside the conversation and returns to it @smoke", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    const { tree, viewer } = await openWideFile(page, state.sessions.long);
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    // Beside the sidebar the file has the main area. Without it, both are readable at once.
    await expect(page.getByTestId("transcript")).toBeHidden();
    await page.getByRole("button", { name: "Close sidebar" }).click();
    const conversation = page.getByTestId("conversation");
    await expect(conversation.getByTestId("transcript")).toBeVisible();
    await expect(conversation.getByTestId("composer")).toBeVisible();
    await expect(tree).toBeHidden();
    const convBox = (await conversation.boundingBox())!;
    const viewBox = (await viewer.boundingBox())!;
    expect(viewBox.x).toBeGreaterThanOrEqual(convBox.x + convBox.width);
    expect(convBox.width).toBeGreaterThanOrEqual(420);

    // Back is the tree as it was left, its folder still open; Forward is the document again.
    await page.getByRole("button", { name: "Back in workspace" }).click();
    await expect(tree.getByRole("treeitem", { name: /wide\.ts/ })).toBeVisible();
    await expect(viewer).toBeHidden();
    await page.getByRole("button", { name: "Forward in workspace" }).click();
    await expect(viewer.getByRole("heading", { name: "wide.ts" })).toBeVisible();
    // The sidebar came back with its tree: put it away again.
    await page.getByRole("button", { name: "Close sidebar" }).click();
    await expect(tree).toBeHidden();

    // Document in main pane: the older placement, the chat one tab away; and back.
    await page.getByRole("button", { name: "Document in main pane" }).click();
    await expect(conversation.getByTestId("document-view")).toBeVisible();
    await expect(page.getByTestId("transcript")).toBeHidden();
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

  test("what is read beside the chat is remembered per session", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    await page.goto(`/code/${state.sessions.long}`);
    const inspector = await openTool(page, "History");
    await expect(inspector).toHaveAttribute("data-view", "history");
    await expect(inspector.getByRole("list", { name: "Commit graph" })).toBeVisible();
    // Another session shows only what was asked for there: nothing yet.
    await select(page, state.rpcRelease.sessionId);
    await expect(page.getByTestId("transcript")).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await openTool(page, "Details");
    await select(page, state.sessions.long);
    await expect(inspector).toHaveAttribute("data-view", "history");
    await select(page, state.rpcRelease.sessionId);
    await expect(inspector).toHaveAttribute("data-view", "task");
  });

  test("turning the screen keeps the draft, the open view and its place", async ({
    page,
    state,
  }) => {
    await page.goto(`/code/${state.sessions.long}`);
    const draft = page.getByLabel("Message to Pi");
    await draft.fill("Kept while turning");
    await draft.blur();
    await openTool(page, "Files");
    const tree = page.getByRole("tree", { name: "Workspace files" });
    await tree.getByRole("treeitem", { name: /^src/ }).click();
    const file = tree.getByRole("treeitem", { name: /wide\.ts/ });
    await expect(file).toBeVisible();
    const { width, height } = page.viewportSize()!;
    for (const size of [
      { width: height, height: width },
      { width, height },
    ]) {
      await page.setViewportSize(size);
      await expect(page.getByTestId("inspector")).toHaveAttribute("data-view", "files");
      await expect(file).toBeVisible();
    }
    await page.goto(`/code/${state.sessions.long}`);
    await expect(draft).toHaveValue("Kept while turning");
    await draft.fill("");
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
      // One command that succeeds: a failed one would stay in the conversation, outside the fold.
      `PHASE3-WRITE:${Buffer.from(`${state.root}/steps-${uid(info)}.txt`).toString("base64url")}`,
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
    );
    await page.goto(`/code/${id}`);
    const transcript = page.getByTestId("transcript");
    const work = transcript.getByTestId("work-row").first();
    await work.getByRole("button", { name: "Inspect steps" }).click();
    const steps = page.getByTestId("steps-view");
    await expect(steps).toBeVisible();
    await expect(steps.getByTestId("tool-row").first()).toContainText(
      "printf phase-three-approved",
    );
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
    const inspector = page.getByTestId("inspector");
    const transcript = page.getByTestId("transcript");
    await expect(inspector).toHaveCount(0);
    await expect(transcript).toBeVisible();
    // No room beside: a view is a drawer, and a document takes the chat's place behind a tab.
    await openTool(page, "Files");
    const drawer = page.getByRole("dialog", { name: "Tools" });
    await expect(drawer.getByTestId("inspector")).toBeVisible();
    await drawer.getByRole("treeitem", { name: /^docs/ }).click();
    await drawer.getByRole("treeitem", { name: /guide\.md/ }).click();
    await expect(drawer).toHaveCount(0);
    await expect(page.getByTestId("document-view")).toBeVisible();
    await expect(transcript).toBeHidden();
    await page.getByRole("tab", { name: "Chat" }).click();
    await expect(transcript).toBeVisible();
    await expect(page.getByTestId("document-view")).toBeHidden();
  });

  test("the start screen begins work when there is no session to show", async ({ page }, info) => {
    test.skip(viewportOf(info) !== "desktop", "Wide layout only");
    // With sessions to pick from, nothing is opened for the person.
    await page.goto("/code");
    await expect(page.getByText("Select a session")).toBeVisible();
    await expect(page.getByRole("region", { name: "New session" })).toHaveCount(0);
    // Parallel specs start sessions: keep those out of this browser as well as the first list.
    const session = (event: { type?: string }) => event.type?.startsWith("session.");
    await page.routeWebSocket("**/ws/client", (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const frame = JSON.parse(String(message));
        if (frame.type === "hello") frame.cursor = null;
        server.send(JSON.stringify(frame));
      });
      server.onMessage((message) => {
        const frame = JSON.parse(String(message));
        if (frame.type === "event" && session(frame.event)) return;
        if (frame.type === "replay")
          frame.events = frame.events.filter((e: { type?: string }) => !session(e));
        if (frame.type === "snapshot") frame.state.sessions = [];
        ws.send(JSON.stringify(frame));
      });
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
    // Activity lists it once, read-only.
    await page.goto("/attention");
    await expect(page.getByTestId("feed-attention").getByTestId("feed-row")).toHaveCount(1);
    // Gone from the source: the detail says so instead of keeping stale actions.
    present = false;
    await page.goto("/code/external/hst_e2e/roam/ws_wait");
    await expect(page.getByText("Source unavailable")).toBeVisible();
  });
});
