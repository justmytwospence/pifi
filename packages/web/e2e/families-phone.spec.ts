import type { Locator, Page } from "@playwright/test";
import { createSession, expect, test, uid } from "./support";

test.skip(({ isMobile }) => !isMobile, "Phone layout only");

interface Family {
  root: string;
  child: string;
  grand: string;
  /** Started by the root too, and asking a question. */
  question: string;
  rootTitle: string;
  childTitle: string;
  grandTitle: string;
  outcomeId: string;
}

/**
 * The browser stack has no session started by another session (that takes an agent's tool call),
 * so the client is told so: `child` and `question` were started by `root`, and `grand` by `child`,
 * with each starter waiting on its reply. The root's transcript also holds the notice a returned reply
 * leaves, so the reply card has something to show.
 */
async function seedFamily(page: Page, family: Family) {
  const starterOf: Record<string, string> = {
    [family.child]: family.root,
    [family.grand]: family.child,
    [family.question]: family.root,
  };
  await page.routeWebSocket("**/ws/client", (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message !== "string") return ws.send(message);
      try {
        ws.send(
          JSON.stringify(
            JSON.parse(message, (_key, value) =>
              value && typeof value === "object" && starterOf[value.id] && "runtime" in value
                ? { ...value, startedBy: { kind: "session", sessionId: starterOf[value.id] } }
                : value,
            ),
          ),
        );
      } catch {
        ws.send(message);
      }
    });
  });
  const createdAt = new Date().toISOString();
  const wait = (id: string, sessionId: string, subscriberSessionId: string) => ({
    id,
    sessionId,
    subscriberSessionId,
    trigger: "launch",
    messageId: null,
    gate: "none",
    gateRounds: 0,
    createdAt,
  });
  await page.route("**/api/session-families", (route) =>
    route.fulfill({
      json: {
        waits: [
          wait("sub_e2e_child", family.child, family.root),
          wait("sub_e2e_grand", family.grand, family.child),
          wait("sub_e2e_question", family.question, family.root),
        ],
        outcomes: [
          {
            subscriberSessionId: family.root,
            snapshot: {
              version: 1,
              outcomeId: family.outcomeId,
              subscriptionId: "sub_e2e_old",
              sessionId: family.grand,
              projectId: null,
              title: family.grandTitle,
              trigger: "launch",
              messageId: null,
              outcome: "replied",
              detail: null,
              occurredAt: createdAt,
              lastReply: "Done: the migration is applied and every check passes.",
              lastReplyTruncated: false,
              evidence: {
                branch: "a-rather-long-branch-name-for-the-started-session",
                dirty: true,
                changedFiles: 12,
                unmerged: true,
                ahead: 3,
                behind: 0,
                pullRequest: {
                  number: 421,
                  url: "https://github.com/o/r/pull/421",
                  state: "OPEN",
                  isDraft: false,
                  checks: { pass: 14, fail: 2, pending: 3 },
                },
                needsInput: false,
                openPermissionRequestIds: [],
                checks: null,
                gateRounds: 0,
              },
            },
          },
        ],
      },
    }),
  );
  await page.route(`**/api/sessions/${family.root}/transcript*`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const items: any[] = Array.isArray(body) ? body : body.items;
    const last = items.at(-1);
    items.push({
      id: "itm_e2e_reply",
      sessionId: family.root,
      order: (last?.order ?? 0) + 1,
      at: createdAt,
      kind: "notice",
      data: {
        level: "info",
        text: `[PiFi session reply ${family.outcomeId}]\nSession: ${family.grandTitle}\nOutcome: Replied`,
      },
    });
    await route.fulfill({ response, json: body });
  });
}

/** The page must not scroll sideways: neither the document nor the app's scroller. */
async function expectNoPageOverflow(page: Page) {
  const wide = await page.evaluate(() => {
    const main = document.getElementById("main");
    return {
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      main: main ? main.scrollWidth - main.clientWidth : 0,
    };
  });
  expect(wide).toEqual({ doc: 0, main: 0 });
}

/** A chip or pill is whole: inside the viewport, and its text not cut off by ellipsis or clipping. */
async function expectWhole(page: Page, el: Locator, { clipped = false } = {}) {
  const box = await el.boundingBox();
  const width = page.viewportSize()!.width;
  expect(box, "the element has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  if (!clipped) {
    expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  }
}

test.describe("session families at phone width", () => {
  let family: Family;

  test.beforeEach(async ({ api, state, page, signIn }, info) => {
    const tag = uid(info);
    // The Board has one card per branch, led by its newest-needing session: the long session leads
    // the main workspace's card, so it is the root. In the list a quiet started session follows
    // its starter under Recent, while the question session asks for the user and is under Needs
    // you.
    const root = state.sessions.long;
    const [child, grand] = [
      await createSession(api, state, `Offspring ${tag}`, "hello offspring"),
      await createSession(api, state, `Descendant ${tag}`, "hello descendant"),
    ];
    family = {
      root,
      child,
      grand,
      question: state.sessions.question,
      rootTitle: "Long transcript session",
      childTitle: `Offspring ${tag}`,
      grandTitle: `Descendant ${tag}`,
      outcomeId: `out_0a1b2c3d-0000-0000-0000-${Date.now().toString(16).padStart(12, "0").slice(-12)}`,
    };
    await signIn();
    await seedFamily(page, family);
  });

  test("the session list nests started sessions under their starter", async ({ page }) => {
    await page.goto("/code");
    const rows = page.getByTestId("session-row");
    const row = (id: string) => page.locator(`[data-testid="session-row"][href^="/code/${id}"]`);
    await expect(row(family.grand)).toBeVisible();
    // Each started session is marked and indented under the root. A started session's own
    // started sessions stay one level in: a deeper tree would not fit a phone's row.
    const left = async (id: string) => (await row(id).boundingBox())!.x;
    const [root, child, grand] = [
      await left(family.root),
      await left(family.child),
      await left(family.grand),
    ];
    expect(child).toBeGreaterThan(root);
    expect(grand).toBe(child);
    for (const id of [family.child, family.grand]) {
      await expect(row(id).getByTestId("row-started")).toBeVisible();
    }
    // The question session sits in another group, away from its starter: no arrow there.
    await expect(row(family.question).getByTestId("row-started")).toHaveCount(0);
    // Order: a started session follows the one that started it.
    const hrefs = await rows.evaluateAll((els) => els.map((el) => el.getAttribute("href") ?? ""));
    const at = (id: string) => hrefs.findIndex((href) => href.startsWith(`/code/${id}`));
    expect(at(family.child)).toBe(at(family.root) + 1);
    expect(at(family.grand)).toBe(at(family.child) + 1);
    // The one whose answer another session waits for leads the list.
    expect(at(family.question)).toBe(0);
    await expect(row(family.root).getByTestId("row-waiting")).toContainText("waiting on");
    await expectWhole(page, row(family.grand).getByTestId("session-title"), {
      clipped: true,
    });
    await expectNoPageOverflow(page);
  });

  test("Board cards show what a session started", async ({ page }) => {
    await page.goto("/board");
    const started = page.getByTestId("card-started-row");
    for (const [title, chips] of [
      [family.childTitle, ["awaited"]],
      ["Question session", ["awaited", "needs you"]],
    ] as const) {
      const row = started.filter({ hasText: title });
      await expect(row).toBeVisible();
      await expectWhole(page, row.getByTestId("started-chip").first());
      for (const chip of chips) {
        await expectWhole(page, row.getByTestId("started-chip").filter({ hasText: chip }));
      }
    }
    await expectNoPageOverflow(page);
  });

  test("Activity ties a started session's item to its starter", async ({ page }) => {
    await page.goto("/attention");
    const blocking = page
      .getByTestId("attention-blocking")
      .filter({ hasText: `blocking ${family.rootTitle}` });
    await expect(blocking).toBeVisible();
    // The relation sits on the item's meta line: clear of its title and its age.
    const row = blocking.locator("xpath=..");
    const relation = (await blocking.boundingBox())!;
    for (const part of [row.locator("span.font-semibold"), row.locator("time")]) {
      const box = (await part.boundingBox())!;
      const overlaps =
        box.x < relation.x + relation.width &&
        relation.x < box.x + box.width &&
        box.y < relation.y + relation.height &&
        relation.y < box.y + box.height;
      expect(overlaps).toBe(false);
    }
    await expectWhole(page, blocking, { clipped: true });
    await expectNoPageOverflow(page);
  });

  test("the conversation says who started it, what it waits on and what needs the user", async ({
    page,
  }) => {
    await page.goto(`/code/${family.child}`);
    const started = page.getByTestId("started-by-session");
    await expect(started).toContainText(`Started by ${family.rootTitle}`);
    await expectWhole(page, started, { clipped: true });
    await expect(page.getByTestId("waiting-on")).toBeVisible();
    await expectNoPageOverflow(page);
    await started.click();
    await expect(page).toHaveURL(new RegExp(`/code/${family.root}`));
    await expect(page.getByTestId("child-needs-input")).toContainText("needs you");
    await expectWhole(page, page.getByTestId("child-needs-input"), { clipped: true });
    await expectNoPageOverflow(page);
  });

  test("a grandchild's pill names its direct starter", async ({ page }) => {
    await page.goto(`/code/${family.grand}`);
    const started = page.getByTestId("started-by-session");
    await expect(started).toContainText(`Started by ${family.childTitle}`);
    await expect(started).not.toContainText(family.rootTitle);
    await expectWhole(page, started, { clipped: true });
    await expectNoPageOverflow(page);
  });

  test("Sessions is listed in Tools and says who started it and what it started", async ({
    page,
  }) => {
    await page.goto(`/code/${family.child}`);
    await page.getByRole("button", { name: "Tools", exact: true }).tap();
    const tools = page.getByTestId("tools");
    await expectNoPageOverflow(page);
    await tools
      .getByRole("region", { name: "Running work", exact: true })
      .getByRole("button", { name: /^Sessions\b/ })
      .tap();
    const panel = page.getByTestId("family-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(`Started by ${family.rootTitle}`);
    await expect(panel.getByTestId("family-child")).toHaveCount(1);
    await expect(panel.getByTestId("family-child")).toContainText(family.grandTitle);
    await expectNoPageOverflow(page);
    // A link from the Board's `?tab=sessions` opens it too.
    await page.goto(`/code/${family.root}?tab=sessions`);
    await expect(page.getByTestId("family-panel")).toContainText(family.childTitle);
  });

  test("a returned reply shows as a card that fits", async ({ page }) => {
    await page.goto(`/code/${family.root}`);
    const card = page.getByTestId("reply-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("the migration is applied");
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const chips = card.getByRole("list", { name: "What PiFi observed" }).locator("li > *");
    expect(await chips.count()).toBeGreaterThan(1);
    for (const chip of await chips.all()) {
      await expectWhole(page, chip, { clipped: true });
    }
    await expectNoPageOverflow(page);
  });
});
