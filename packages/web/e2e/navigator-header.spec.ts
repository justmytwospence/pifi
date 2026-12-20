import type { Page } from "@playwright/test";
import { densityPrefs, expect, poll, test, uid, viewportOf } from "./support";

/** Rewrite what the client socket receives with a JSON reviver, then `after` on the message. */
async function rewriteSync(
  page: Page,
  reviver: (key: string, value: any) => any,
  after: (message: any) => any = (m) => m,
) {
  await page.routeWebSocket("**/ws/client", (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message !== "string") return ws.send(message);
      try {
        const rewritten = after(JSON.parse(message, reviver));
        if (rewritten !== null) ws.send(JSON.stringify(rewritten));
      } catch {
        ws.send(message);
      }
    });
  });
}

/** A terminal view of `client` on `machine`, as the host reports one in `Session.viewers`. */
function viewer(client: string, machine: string) {
  return {
    id: `v_${client}`,
    clientId: client,
    paneId: null,
    machine,
    auto: false,
    leader: true,
    passive: false,
  };
}

/**
 * Pretend session `id` is viewed in a pane of `client` on `machine` (`pifi tui` or `pifi run`
 * there): the browser test stack has no terminal client, so the client socket adds the view.
 */
async function viewedIn(page: Page, id: string, client: string, machine: string) {
  await rewriteSync(page, (_key, value) =>
    value && typeof value === "object" && value.id === id && "runtime" in value
      ? { ...value, viewers: [viewer(client, machine)] }
      : value,
  );
}

/**
 * Header controls that overlap one another, leave the header, or clip their own text. Nested
 * elements (a count inside its radio) are not compared.
 */
async function headerProblems(page: Page): Promise<string[]> {
  return page.getByTestId("navigator-header").evaluate((root) => {
    const box = root.getBoundingClientRect();
    const name = (e: Element) =>
      `${e.tagName.toLowerCase()}[${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30)}]`;
    const els = [
      ...root.querySelectorAll(
        "h2, button, select, label, input, [data-chip-scroll], [data-testid^='filter-count'], [data-testid='where-chip'] > span",
      ),
    ].filter((e) => {
      const r = e.getBoundingClientRect();
      // Chips scroll inside their row by design; the row itself is checked.
      return r.width > 0 && r.height > 0 && !e.parentElement?.closest("[data-chip-scroll]");
    });
    const out: string[] = [];
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5)
        out.push(`${name(e)} leaves the header`);
      const truncates =
        getComputedStyle(e).textOverflow === "ellipsis" ||
        e.tagName === "SELECT" ||
        e.hasAttribute("data-chip-scroll");
      if (!truncates && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)} clips its text`);
    }
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i]!;
        const b = els[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const p = a.getBoundingClientRect();
        const q = b.getBoundingClientRect();
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (w > 0.5 && h > 0.5) out.push(`${name(a)} overlaps ${name(b)}`);
      }
    }
    return out;
  });
}

async function chooseGroup(page: Page, name: RegExp) {
  await page.getByTestId("navigator").getByRole("button", { name: "View options" }).click();
  // Group choices precede the sort choices, which also include Status.
  await page.getByRole("menuitemradio", { name }).first().click();
}

async function filterLocation(page: Page, label: string) {
  await page.getByTestId("navigator").getByRole("button", { name: "View options" }).click();
  await page.getByRole("menuitem", { name: "Filter by run location…" }).click();
  const dialog = page.getByRole("dialog", { name: "Filter by run location" });
  await dialog.getByLabel("Run location").selectOption({ label });
  await expect(dialog).toHaveCount(0);
}

test.describe("Sessions navigator header", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("status groups fold and keep the open session", async ({ page, state }, info) => {
    test.skip(viewportOf(info) === "mobile", "the phone list has no pane to fold");
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const open = nav.locator('[data-testid="session-row"][aria-current="page"]');
    await expect(open).toBeVisible();
    const group = nav
      .getByTestId("session-group")
      .filter({ has: page.locator('[data-testid="session-row"][aria-current="page"]') });
    const rows = group.getByTestId("session-row");
    await group.getByRole("button", { name: /^Collapse / }).click();
    await expect(group.getByRole("button", { name: /^Expand / })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    // The open session stays; the rest of the group is folded away.
    await expect(open).toBeVisible();
    await expect(rows).toHaveCount(1);
    await group.getByRole("button", { name: /^Expand / }).click();
    await expect(group.getByRole("button", { name: /^Collapse / })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  test("project cards retain the selected session when folded", async ({ page, state }, info) => {
    test.skip(viewportOf(info) !== "desktop", "desktop only");
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const open = nav.locator('[data-testid="session-row"][aria-current="page"]');
    await expect(open).toBeVisible();

    const statusGroup = nav
      .getByTestId("session-group")
      .filter({ has: page.locator('[data-testid="session-row"][aria-current="page"]') });
    const backgroundColor = async (locator: typeof statusGroup) =>
      locator.evaluate((el) => getComputedStyle(el).backgroundColor);
    const statusBackground = await backgroundColor(statusGroup);
    expect(statusBackground === "transparent" || statusBackground === "rgba(0, 0, 0, 0)").toBe(
      true,
    );

    await chooseGroup(page, /^Project\b/);
    const projectGroup = nav
      .getByTestId("session-group")
      .filter({ has: page.locator('[data-testid="session-row"][aria-current="page"]') });
    await expect(projectGroup).toBeVisible();
    await expect.poll(() => backgroundColor(projectGroup)).not.toBe(statusBackground);
    const radius = await projectGroup.evaluate((el) => getComputedStyle(el).borderRadius);
    expect(parseFloat(radius)).toBeGreaterThan(0);
    const selectedBackground = await open.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(selectedBackground).not.toBe("transparent");
    expect(selectedBackground).not.toBe(statusBackground);

    await projectGroup.getByRole("button", { name: /^Collapse / }).click();
    await expect(open).toBeVisible();
    await expect(projectGroup.getByTestId("session-row")).toHaveCount(1);
    await projectGroup.getByRole("button", { name: /^Expand / }).click();
    await expect(projectGroup.getByRole("button", { name: /^Collapse / })).toBeVisible();
    await expect(projectGroup.getByRole("button", { name: "New session" })).toBeVisible();
  });

  test("quiet filter rows above the first session; one action clears every filter", async ({
    page,
    api,
    state,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    await page.goto(phone ? "/code" : `/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const row = nav.getByTestId("session-row").first();
    await expect(row).toBeVisible();

    // Height above the first session row: 255 px at 1440x900 and 281 px at 390x844 before; a
    // phone's large title (34 px, as iOS) takes the rest.
    const top = (await nav.boundingBox())!.y;
    const offset = Math.round((await row.boundingBox())!.y - top);
    info.annotations.push({
      type: "header-height",
      description: `${offset}px`,
    });
    expect(offset).toBeLessThan(phone ? 230 : 255);

    const header = nav.getByTestId("navigator-header");
    // A phone's scope title and search are in the screen's bar, above the filter rows.
    const bar = phone ? nav : header;
    await expect(bar.getByLabel("Scope", { exact: true })).toHaveValue("");
    await expect(nav.getByTestId("scope-chip")).not.toHaveAttribute("data-active", "true");
    await expect(nav.getByTestId("where-chip")).toHaveCount(0);
    await expect(nav.getByTestId("clear-filters")).toHaveCount(0);
    // The status summary is folded into the filter: each option counts the rows it lists.
    await expect(nav.getByTestId("status-summary")).toHaveCount(0);
    await expect(nav.getByTestId("filter-count-active")).toHaveText(/^\d+$/);
    await expect(nav.getByTestId("filter-count-attention")).not.toHaveText("0");
    await expect(nav.getByTestId("filter-count-current")).toHaveText(/^\d+$/);
    await expect(nav.getByTestId("filter-count-archived")).toHaveCount(0);
    await expect(nav.getByTestId("session-filters")).toBeVisible();
    const heading = phone
      ? nav.getByRole("heading", { level: 1 })
      : header.getByRole("heading", { name: "Sessions" });
    await expect(heading).toBeVisible();
    await expect(
      (phone ? page : header).getByRole("button", { name: "New session" }),
    ).toBeVisible();
    const headingBox = (await heading.boundingBox())!;
    const filtersBox = (await nav.getByTestId("session-filters").boundingBox())!;
    expect(filtersBox.y).toBeGreaterThan(headingBox.y);
    // Sessions are grouped by status by default.
    await expect(nav.getByTestId("session-group").first()).toBeVisible();
    const filters = nav.getByRole("radiogroup", { name: "Session filter" });
    const active = filters.getByRole("radio", { name: /^Active/ });
    const attention = filters.getByRole("radio", { name: /^Needs input/ });
    await expect(active).toBeChecked();
    await active.focus();
    await page.keyboard.press("ArrowRight");
    await expect(attention).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(active).toBeChecked();
    await nav.getByRole("button", { name: "View options" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Open latest session needing input" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    const search = bar.getByLabel("Search sessions", { exact: true });
    if (phone) {
      // Search collapses to an icon on the phone.
      await expect(bar.getByRole("searchbox")).toHaveCount(0);
      await nav.getByTestId("toggle-search").tap();
    }
    if (!phone) {
      await page.keyboard.press("/");
      await expect(search).toBeFocused();
    }
    await bar.getByRole("searchbox", { name: "Search sessions" }).fill("Long transcript");
    await expect(nav.getByTestId("session-row")).toHaveCount(1);
    await expect(nav.getByTestId("filter-count-active")).toHaveText("1");
    // One filter clears on its own; Clear appears once two are set.
    await expect(nav.getByTestId("clear-filters")).toHaveCount(0);
    if (phone) {
      // On the phone the search field takes the title row; Cancel puts the scope back and
      // clears the query. Needs input is the second filter there.
      await nav.getByTestId("toggle-search").tap();
      await expect(bar.getByRole("searchbox")).toHaveCount(0);
      await attention.tap();
    }

    // A selected view is highlighted with its own clear.
    const v = await api("POST", "/api/scopes", {
      name: `chip-${uid(info)}`,
      mode: "pinned",
    });
    await bar.getByLabel("Scope", { exact: true }).selectOption(v.id);
    await expect(nav.getByTestId("scope-chip")).toHaveAttribute("data-active", "true");
    await expect(nav.getByRole("button", { name: "Edit scope" })).toHaveCount(0);
    await bar.getByLabel("Scope", { exact: true }).selectOption("__edit");
    await expect(page.getByRole("dialog", { name: "Edit scope" })).toBeVisible();
    await page.keyboard.press("Escape");
    await nav.getByTestId("clear-filters").click();
    await expect(nav.getByTestId("clear-filters")).toHaveCount(0);
    await expect(bar.getByLabel("Scope", { exact: true })).toHaveValue("");
    await expect(nav.getByTestId("scope-chip")).not.toHaveAttribute("data-active", "true");
    if (phone) await expect(bar.getByRole("searchbox")).toHaveCount(0);
    else await expect(search).toHaveValue("");
    await bar.getByLabel("Scope", { exact: true }).selectOption(v.id);
    await bar.getByLabel("Scope", { exact: true }).selectOption("");
    await bar.getByLabel("Scope", { exact: true }).selectOption("__new");
    await expect(page.getByRole("dialog", { name: "New scope" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar.getByLabel("Scope", { exact: true })).toHaveValue("");
    await api("DELETE", `/api/scopes/${v.id}`);
  });

  test("run location filters independently of grouping", async ({ page, state }, info) => {
    const phone = viewportOf(info) === "mobile";
    await viewedIn(page, state.sessions.long, "herdr:default@mac-pro", state.hostName);
    await densityPrefs(page, { density: "comfortable", densityFit: false });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    const long = nav.getByTestId("session-row").filter({ hasText: "Long transcript session" });
    await expect(long.getByTestId("row-where")).toHaveText(`herdr default on ${state.hostName}`);

    // The location picker works in an ungrouped list.
    await chooseGroup(page, /^None\b/);
    await filterLocation(page, `herdr default on ${state.hostName}`);
    await expect(nav.getByTestId("session-group")).toHaveCount(0);
    await expect(nav.getByTestId("where-chip")).toContainText(`herdr default on ${state.hostName}`);
    await expect(nav.getByTestId("session-row")).toHaveCount(1);
    await expect(nav.getByTestId("filter-count-active")).toHaveText("1");

    await nav.getByTestId("new-session").click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expect(dialog.getByTestId("new-session-where")).toContainText(
      "Clear the run location filter",
    );
    await page.keyboard.press("Escape");
    if (!phone) {
      await page.goto(`/code/${state.sessions.question}`);
      await expect(nav.getByTestId("row-outside")).toHaveText(
        `Not in herdr default on ${state.hostName}`,
      );
      await expect(nav.getByTestId("row-outside")).toHaveAttribute("data-reason", "where");
    }
    await nav.getByRole("button", { name: "Clear run location" }).click();
    await expect(nav.getByTestId("where-chip")).toHaveCount(0);
    await chooseGroup(page, /^Host\b/);
    await expect(
      nav.getByTestId("session-group").getByRole("heading", { name: new RegExp(state.hostName) }),
    ).toBeVisible();
    await expect(
      nav.getByTestId("session-group").getByRole("heading", { name: /PiFi|Terminal/ }),
    ).toHaveCount(0);
    await nav.getByRole("button", { name: `Only ${state.hostName}`, exact: true }).click();
    await expect(nav.getByTestId("where-chip")).toBeVisible();
    await nav.getByRole("button", { name: "Clear run location" }).click();
  });

  test("nothing overlaps or clips at narrow widths, with a scope and location set", async ({
    page,
    api,
    state,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    const v = await api("POST", "/api/scopes", {
      name: `A rather long view name ${uid(info)}`,
      mode: "all",
    });
    await viewedIn(page, state.sessions.long, "herdr:a-long-terminal-name@mac-pro", state.hostName);
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    await expect(nav.getByTestId("session-row").first()).toBeVisible();
    const sep = page.getByRole("separator", { name: "Resize navigator" });
    // The navigator's minimum, and its default.
    const widths = phone ? [360, 390] : ["Home", "Enter"];
    for (const key of widths) {
      if (typeof key === "number") {
        await page.setViewportSize({ width: key, height: 844 });
      } else {
        await sep.focus();
        await page.keyboard.press(key);
      }
      expect(await headerProblems(page)).toEqual([]);
      await nav.getByLabel("Scope", { exact: true }).selectOption(v.id);
      expect(await headerProblems(page)).toEqual([]);
      await filterLocation(page, `herdr a-long-terminal-name on ${state.hostName}`);
      await expect(nav.getByTestId("where-chip")).toBeVisible();
      expect(await headerProblems(page)).toEqual([]);
      await nav.getByTestId("clear-filters").click();
      await expect(nav.getByTestId("where-chip")).toHaveCount(0);
    }
    await api("DELETE", `/api/scopes/${v.id}`);
  });

  test("shared rows expose branch details without crowding the title", async ({
    page,
    api,
    state,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    const branch = `presentation-${uid(info)}`;
    const title = `A long primary session title that is cut to one line ${branch}`;
    const first = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      branch,
      title,
    });
    await poll("the phone branch worktree", async () => {
      const session = await api("GET", `/api/sessions/${first.session.id}`);
      return session.workspaceId && session.runtime === "idle";
    });
    await rewriteSync(page, (_key, value) =>
      value && typeof value === "object" && value.id === first.session.id && "runtime" in value
        ? {
            ...value,
            runtime: "running",
            viewers: [viewer("herdr:fixture@mac-pro", "mac-pro")],
          }
        : value,
    );
    await densityPrefs(page, { density: "standard", densityFit: false });
    await page.goto(phone ? "/code" : `/code/${first.session.id}`);
    const nav = page.getByTestId("navigator");
    const place = `${state.projectName} · ${branch}`;
    const uniqueRow = nav.getByTestId("session-row").filter({ hasText: place });
    await expect(uniqueRow.getByTestId("session-title")).toHaveText(place);
    expect((await uniqueRow.innerText()).split(place)).toHaveLength(2);
    if (phone) await uniqueRow.tap();
    await expect(page.getByRole("heading", { name: place, exact: true })).toBeVisible();
    if (phone) await page.getByRole("link", { name: "Back to sessions" }).tap();
    const extra = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      branch,
      title: `Extra ${branch}`,
      another: true,
    });
    await page.reload();
    // Comfortable density can add a terminal-only details line; compare like-for-like rows.
    // The newest session keeps the plain name; the older one takes its title's first words.
    const older = `${place} · A long primary…`;
    const titled = (text: string) =>
      nav.getByTestId("session-row").filter({
        has: page.getByTestId("session-title").filter({
          hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
        }),
      });
    const row = titled(older);
    const sibling = titled(place);
    await expect(row.getByTestId("session-title")).toHaveAttribute("title", new RegExp(title));
    await expect(sibling.getByTestId("session-title")).toHaveText(place);
    if (!phone) await expect(page.getByRole("heading", { name: older, exact: true })).toBeVisible();
    await expect(row.getByTestId("row-annotations")).toHaveCount(0);
    expect(await row.evaluate((el) => el.querySelector("button") === null)).toBe(true);
    if (phone) await nav.getByTestId("toggle-search").tap();
    await nav.getByRole("searchbox", { name: "Search sessions" }).fill(branch.slice(-8));
    await expect(nav.getByTestId("filter-count-active")).toHaveText("2");
    await nav.getByRole("button", { name: "View options" }).click();
    await page.getByRole("menuitemradio", { name: /^Name\b/ }).click();
    for (const group of [/^None\b/, /^Project\b/, /^Host\b/, /^Status\b/]) {
      await chooseGroup(page, group);
      await expect(row).toBeVisible();
      await expect(sibling).toBeVisible();
      await expect(nav.getByTestId("filter-count-active")).toHaveText("2");
      if (group.source.startsWith("^None"))
        await expect(nav.getByTestId("session-group")).toHaveCount(0);
      else await expect(nav.getByTestId("session-group").first()).toBeVisible();
      await nav.getByRole("button", { name: "View options" }).click();
      await expect(page.getByRole("menuitemradio", { name: /^Name\b/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await page.keyboard.press("Escape");
    }
    for (const width of phone
      ? [360, 390]
      : viewportOf(info) === "desktop"
        ? [220, 264, 360]
        : [220, 264]) {
      if (phone) await page.setViewportSize({ width, height: 844 });
      else {
        const sep = page.getByRole("separator", { name: "Resize navigator" });
        await sep.focus();
        await page.keyboard.press(width === 220 ? "Home" : width === 264 ? "Enter" : "End");
        await expect(sep).toHaveAttribute("aria-valuenow", String(width));
      }
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        for (const group of ["none", "project"] as const) {
          await chooseGroup(page, group === "none" ? /^None\b/ : /^Project\b/);
          // Regrouping slides rows to their new places; measure where they land.
          await nav.evaluate((el) =>
            Promise.allSettled(
              el
                .getAnimations({ subtree: true })
                .filter((a) => a.id === "flip")
                .map((a) => a.finished),
            ),
          );
          const titleBox = (await row.getByTestId("session-title").boundingBox())!;
          const timeBox = (await row.getByTestId("row-activity").boundingBox())!;
          const lineHeight = await row
            .getByTestId("session-title")
            .evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight));
          // Rows have one height: the title stays on one line and ends in an ellipsis.
          expect(titleBox.height).toBeLessThanOrEqual(lineHeight + 1);
          expect(
            await row
              .getByTestId("session-title")
              .evaluate((el) => el.scrollWidth > el.clientWidth),
          ).toBe(true);
          // Sub-pixel layout can differ by a hair while another row is still gliding into place.
          expect((await row.boundingBox())!.height).toBeCloseTo(
            (await sibling.boundingBox())!.height,
            1,
          );
          expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(timeBox.x + 1);
          expect(
            Math.abs((await row.boundingBox())!.x - (await sibling.boundingBox())!.x),
          ).toBeLessThanOrEqual(1);
          expect(await headerProblems(page)).toEqual([]);
          expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          const name = `flat-${group}-${phone ? "phone" : "pane"}-${width}-${colorScheme}`;
          const screenshot = info.outputPath(`${name}.png`);
          await nav.screenshot({ path: screenshot });
          await info.attach(name, {
            path: screenshot,
            contentType: "image/png",
          });
        }
      }
    }
    if (!phone) {
      await page.goto(`/code/${extra.session.id}`);
      await expect(sibling).toHaveAttribute("aria-current", "page");
    }
  });

  test("rows keep an urgent preview at every density", async ({ page, state }) => {
    await densityPrefs(page, { density: "compact", densityFit: false });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    const question = nav.getByTestId("session-row").filter({ hasText: "Question session" });
    await expect(question).toBeVisible();
    await expect(question.getByTestId("row-preview")).not.toBeEmpty();
    await expect(question.getByTestId("row-where")).toBeHidden();
    await expect(question).toHaveAttribute("href", `/code/${state.sessions.question}`);
  });

  test("a short list uses the roomiest density that fits", async ({ page }) => {
    await densityPrefs(page, { density: "compact", densityFit: true });
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 1600 });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    await nav
      .getByRole("radiogroup", { name: "Session filter" })
      .getByRole("radio", { name: /^Needs input/ })
      .click();
    await expect(nav.locator("[data-list-density]")).toHaveAttribute(
      "data-list-density",
      "comfortable",
    );
    await densityPrefs(page, { density: "compact", densityFit: false });
    await page.goto("/code");
    await expect(page.getByTestId("navigator").locator("[data-list-density]")).toHaveAttribute(
      "data-list-density",
      "compact",
    );
  });

  test("with an empty catalog the navigator links to Projects without looking for local repos", async ({
    page,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    // Parallel specs add Projects and sessions against the same coordinator. Keep those live
    // events out of this browser as well as clearing the initial snapshot.
    const onEmptyCatalog = (event: { type?: string }) =>
      !event.type?.startsWith("project.") && !event.type?.startsWith("session.");
    await rewriteSync(
      page,
      (key, value) =>
        (key === "projects" || key === "sessions") && Array.isArray(value) ? [] : value,
      (message) => {
        if (message.type === "event" && !onEmptyCatalog(message.event)) return null;
        if (message.type === "replay")
          return { ...message, events: message.events.filter(onEmptyCatalog) };
        return message;
      },
    );
    let suggestions = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith("/project-suggestions")) suggestions++;
    });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    await expect(nav.getByText("No active projects", { exact: true })).toBeVisible();
    // A phone's New session is the tab bar's button beside the list.
    await expect((phone ? page : nav).getByTestId("new-session")).toBeDisabled();
    await expect(nav.getByTestId("navigator-filters")).toHaveCount(0);
    if (!phone) {
      const sep = page.getByRole("separator", { name: "Resize navigator" });
      await sep.focus();
      await page.keyboard.press("Home");
    }
    expect(await headerProblems(page)).toEqual([]);
    await nav.getByRole("link", { name: "Open Projects" }).click();
    await expect(page).toHaveURL(/\/settings\/projects/);
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect(suggestions).toBe(0);
  });
});
