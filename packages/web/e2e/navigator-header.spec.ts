import type { Locator, Page } from "@playwright/test";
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
 * elements are not compared.
 */
async function headerProblems(page: Page): Promise<string[]> {
  return page.getByTestId("navigator-header").evaluate((root) => {
    const box = root.getBoundingClientRect();
    const name = (e: Element) =>
      `${e.tagName.toLowerCase()}[${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30)}]`;
    const els = [...root.querySelectorAll("h1, h2, button, label, input")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const out: string[] = [];
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5)
        out.push(`${name(e)} leaves the header`);
      const truncates = getComputedStyle(e).textOverflow === "ellipsis";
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

/** Pick from the one host and scope menu. "All sessions" is both a scope (first) and what to show. */
async function choose(page: Page, name: string, which: "first" | "last" = "first") {
  await page.getByTestId("host-filter").click();
  await page.getByRole("menuitemradio", { name, exact: true })[which]().click();
  await expect(page.getByRole("menu", { name: "Host and scope" })).toHaveCount(0);
}

/** A session's row, wherever its link leads in the session. */
const rowOf = (nav: Locator, id: string) =>
  nav.locator(`[data-testid="session-row"][href^="/code/${id}"]`);

test.describe("Sessions navigator header", () => {
  test.beforeEach(async ({ signIn }) => {
    await signIn();
  });

  test("sessions are listed under Needs you, Working and Recent, with no empty heading", async ({
    page,
    state,
  }, info) => {
    await page.goto(viewportOf(info) === "mobile" ? "/code" : `/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const groups = nav.getByTestId("session-group");
    const group = (name: string) =>
      groups.filter({ has: page.getByRole("heading", { name, exact: true }) });
    await expect(rowOf(group("Needs you"), state.sessions.question)).toBeVisible();
    await expect(rowOf(group("Working"), state.runningSessionId)).toBeVisible();
    await expect(rowOf(group("Recent"), state.sessions.long)).toBeVisible();
    expect(await groups.getByRole("heading").allTextContents()).toEqual([
      "Needs you",
      "Working",
      "Recent",
    ]);
    for (const section of await groups.all()) {
      expect(await section.getByTestId("session-row").count()).toBeGreaterThan(0);
    }
    // Each session once, and nothing folded away.
    await expect(rowOf(nav, state.sessions.question)).toHaveCount(1);
    await expect(nav.getByRole("button", { name: /^(Collapse|Expand) / })).toHaveCount(0);
  });

  test("the open session is the one tinted row, and stays listed when a filter hides it", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) !== "desktop", "desktop only");
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const open = nav.locator('[data-testid="session-row"][aria-current="page"]');
    await expect(open).toHaveCount(1);
    await expect(open).toHaveAttribute("href", `/code/${state.sessions.long}`);
    const background = (target: Locator) =>
      target.evaluate((el) => getComputedStyle(el).backgroundColor);
    const clear = ["transparent", "rgba(0, 0, 0, 0)"];
    // Flat rows in flat sections: the selection is the only fill.
    expect(clear).toContain(await background(rowOf(nav, state.sessions.question)));
    expect(clear).toContain(await background(nav.getByTestId("session-group").first()));
    expect(clear).not.toContain(await background(open));

    await choose(page, state.pty.hostName);
    await expect(rowOf(nav, state.pty.release.sessionId)).toBeVisible();
    await expect(open).toBeVisible();
    await expect(open.getByTestId("row-outside")).toHaveText(`Not in ${state.pty.hostName}`);
    await expect(rowOf(nav, state.rpcRelease.sessionId)).toHaveCount(0);
    await choose(page, "All hosts");
    await expect(open.getByTestId("row-outside")).toHaveCount(0);
  });

  test("rows run from edge to edge, and the host menu stays inside the window @smoke", async ({
    page,
    state,
  }, info) => {
    test.skip(viewportOf(info) === "mobile", "A phone picks a host in a sheet");
    await page.goto(`/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const rows = nav.getByTestId("session-row");
    await expect(rows.first()).toBeVisible();
    // One list with rules: no row is inset, rounded or framed, the open one included.
    const shapes = await rows.evaluateAll((els) =>
      els.map((e) => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.width), s.borderRadius, s.boxShadow].join("|");
      }),
    );
    expect(new Set(shapes).size).toBe(1);
    expect(shapes[0]).toMatch(/\|0px\|none$/);
    const box = (await nav.boundingBox())!;
    expect((await rows.first().boundingBox())!.width).toBeGreaterThan(box.width - 4);

    const { width } = page.viewportSize()!;
    for (const height of [page.viewportSize()!.height, 420]) {
      await page.setViewportSize({ width, height });
      await page.getByTestId("host-filter").click();
      const menu = page.getByRole("menu", { name: "Host and scope" });
      await expect(menu).toBeVisible();
      // Every corner is the menu itself: nothing covers or cuts it.
      const corners = await menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [
          [r.left + 6, r.top + 6],
          [r.right - 6, r.top + 6],
          [r.left + 6, r.bottom - 6],
          [r.right - 6, r.bottom - 6],
        ].map(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
      });
      expect(corners).toEqual([true, true, true, true]);
      const at = (await menu.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(8);
      expect(at.y + at.height).toBeLessThanOrEqual(height - 8 + 1);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(page.getByTestId("host-filter")).toBeFocused();
    }
  });

  test("one search and one menu above the first session; Reset filters clears both", async ({
    page,
    api,
    state,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    await page.goto(phone ? "/code" : `/code/${state.sessions.long}`);
    const nav = page.getByTestId("navigator");
    const row = nav.getByTestId("session-row").first();
    await expect(row).toBeVisible();

    // Height above the first session row, without the Activity row (it is there only while
    // something outside the sessions is outstanding).
    const top = (await nav.boundingBox())!.y;
    const activity = nav.getByTestId("activity-row");
    const activityHeight = (await activity.count())
      ? (await activity.boundingBox())!.height + 8
      : 0;
    const offset = Math.round((await row.boundingBox())!.y - top - activityHeight);
    info.annotations.push({ type: "header-height", description: `${offset}px` });
    expect(offset).toBeLessThan(phone ? 230 : 255);

    const header = nav.getByTestId("navigator-header");
    // A phone's search is in the screen's bar, above the filter.
    const bar = phone ? nav : header;
    const filter = nav.getByTestId("host-filter");
    await expect(filter).toHaveAccessibleName("Host and scope: All hosts");
    await expect(nav.getByTestId("show-all-hosts")).toHaveCount(0);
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

    await filter.click();
    await expect(
      page.getByRole("menuitem", { name: "Open what has waited longest" }),
    ).toBeVisible();
    await expect(page.getByRole("menuitemradio", { name: "All hosts" })).toBeChecked();
    await page.keyboard.press("Escape");
    // Needs you alone, then everything again.
    await choose(page, "Needs you");
    await expect(filter).toContainText("All hosts · Needs you");
    await expect(nav.getByTestId("session-group")).toHaveCount(1);
    await expect(rowOf(nav, state.sessions.question)).toBeVisible();
    await choose(page, "All sessions", "last");
    await expect(rowOf(nav, state.sessions.long)).toBeVisible();

    const search = bar.getByRole("searchbox", { name: "Search sessions" });
    if (phone) {
      // Search collapses to an icon on the phone.
      await expect(search).toHaveCount(0);
      await nav.getByTestId("toggle-search").tap();
    } else {
      await page.keyboard.press("/");
      await expect(search).toBeFocused();
    }
    await search.fill("Long transcript");
    await expect(nav.getByTestId("session-row")).toHaveCount(1);
    if (phone) {
      // Cancel closes the search and clears the query.
      await nav.getByTestId("toggle-search").tap();
      await expect(search).toHaveCount(0);
      await expect(rowOf(nav, state.sessions.question)).toBeVisible();
      await nav.getByTestId("toggle-search").tap();
      await search.fill("Long transcript");
    }

    // The selected scope is named, and one button clears it with the search.
    const v = await api("POST", "/api/scopes", { name: `chip-${uid(info)}`, mode: "pinned" });
    await choose(page, v.name);
    await expect(filter).toHaveAccessibleName(`Host and scope: All hosts · ${v.name}`);
    await filter.click();
    await page.getByRole("menuitem", { name: /^Edit scope…/ }).click();
    await expect(page.getByRole("dialog", { name: "Edit scope" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Edit scope" })).toHaveCount(0);
    await nav.getByRole("button", { name: "Reset filters" }).click();
    await expect(filter).toHaveAccessibleName("Host and scope: All hosts");
    if (phone) await expect(search).toHaveCount(0);
    else await expect(search).toHaveValue("");
    await expect(rowOf(nav, state.sessions.question)).toBeVisible();

    await filter.click();
    await page.getByRole("menuitem", { name: "New scope…" }).click();
    await expect(page.getByRole("dialog", { name: "New scope" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filter).toHaveAccessibleName("Host and scope: All hosts");
    await api("DELETE", `/api/scopes/${v.id}`);
  });

  test("a run location filters the list, and says when it hides what needs you", async ({
    page,
    state,
  }, info) => {
    const phone = viewportOf(info) === "mobile";
    const herdr = `herdr default on ${state.hostName}`;
    await viewedIn(page, state.sessions.long, "herdr:default@mac-pro", state.hostName);
    await densityPrefs(page, { density: "comfortable", densityFit: false });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    const filter = nav.getByTestId("host-filter");
    await expect(rowOf(nav, state.sessions.long)).toContainText(state.hostName);

    await choose(page, herdr);
    await expect(filter).toContainText(herdr);
    await expect(nav.getByTestId("session-row")).toHaveCount(1);
    await expect(rowOf(nav, state.sessions.long)).toBeVisible();

    await (phone ? page : nav).getByTestId("new-session").click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expect(dialog.getByTestId("new-session-where")).toContainText(
      "Clear the run location filter",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    if (!phone) {
      await page.goto(`/code/${state.sessions.question}`);
      await expect(nav.getByTestId("row-outside")).toHaveText(`Not in ${herdr}`);
    }
    // The question waits elsewhere: the filter says so, and one press shows it.
    await expect(nav.getByTestId("show-all-hosts")).toContainText(
      /Show all hosts \(\d+ needs? you\)/,
    );
    await nav.getByTestId("show-all-hosts").click();
    await expect(filter).toHaveAccessibleName("Host and scope: All hosts");
    await expect(rowOf(nav, state.sessions.question)).toBeVisible();

    // One branch name on two machines stays two sessions, each on its own host.
    const [rpc, pty] = [
      rowOf(nav, state.rpcRelease.sessionId),
      rowOf(nav, state.pty.release.sessionId),
    ];
    await expect(rpc).toBeVisible();
    await expect(pty).toBeVisible();
    await choose(page, state.hostName);
    await expect(rpc).toBeVisible();
    await expect(pty).toHaveCount(0);
    // The choice survives a reload.
    await page.reload();
    await expect(filter).toContainText(state.hostName);
    await expect(rpc).toBeVisible();
    await expect(pty).toHaveCount(0);
    await choose(page, "All hosts");
    await expect(pty).toBeVisible();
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
      await choose(page, v.name);
      expect(await headerProblems(page)).toEqual([]);
      await choose(page, `herdr a-long-terminal-name on ${state.hostName}`);
      // The question it hides adds Show all hosts to the row.
      await expect(nav.getByTestId("show-all-hosts")).toBeVisible();
      expect(await headerProblems(page)).toEqual([]);
      await choose(page, "All hosts");
      await choose(page, "All sessions");
      await expect(nav.getByTestId("host-filter")).toHaveAccessibleName(
        "Host and scope: All hosts",
      );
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
      hostId: state.hostId,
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
    const row = rowOf(nav, first.session.id);
    await expect(row.getByTestId("session-title")).toHaveText(place);
    expect((await row.innerText()).split(place)).toHaveLength(2);
    if (phone) await row.tap();
    // The session itself is headed by its title; the row says where it is.
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    if (phone) await page.getByRole("link", { name: "Back to sessions" }).tap();
    const extra = await api("POST", "/api/branches/open", {
      projectId: state.projectId,
      hostId: state.hostId,
      branch,
      title: `Extra ${branch}`,
      another: true,
    });
    await page.reload();
    // The newest session keeps the plain name; the older one takes its title's first words.
    const older = `${place} · A long primary…`;
    const sibling = rowOf(nav, extra.session.id);
    await expect(row.getByTestId("session-title")).toHaveText(older);
    await expect(row.getByTestId("session-title")).toHaveAttribute("title", new RegExp(title));
    await expect(sibling.getByTestId("session-title")).toHaveText(place);
    expect(await row.evaluate((el) => el.querySelector("button") === null)).toBe(true);
    if (phone) await nav.getByTestId("toggle-search").tap();
    await nav.getByRole("searchbox", { name: "Search sessions" }).fill(branch.slice(-8));
    await expect(nav.getByTestId("session-row")).toHaveCount(2);
    // One is working and one is not: each is under its own heading.
    await expect(nav.getByTestId("session-group")).toHaveCount(2);
    for (const width of phone
      ? [360, 390]
      : viewportOf(info) === "desktop"
        ? [220, 320, 360]
        : [220, 300]) {
      if (phone) await page.setViewportSize({ width, height: 844 });
      else {
        const sep = page.getByRole("separator", { name: "Resize navigator" });
        await sep.focus();
        await page.keyboard.press(width === 220 ? "Home" : width === 360 ? "End" : "Enter");
        await expect(sep).toHaveAttribute("aria-valuenow", String(width));
      }
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        const titleBox = (await row.getByTestId("session-title").boundingBox())!;
        const timeBox = (await row.getByTestId("row-activity").boundingBox())!;
        const lineHeight = await row
          .getByTestId("session-title")
          .evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight));
        // Rows have one height: the title stays on one line and ends in an ellipsis.
        expect(titleBox.height).toBeLessThanOrEqual(lineHeight + 1);
        expect(
          await row.getByTestId("session-title").evaluate((el) => el.scrollWidth > el.clientWidth),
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
        const name = `flat-${phone ? "phone" : "pane"}-${width}-${colorScheme}`;
        const screenshot = info.outputPath(`${name}.png`);
        await nav.screenshot({ path: screenshot });
        await info.attach(name, { path: screenshot, contentType: "image/png" });
      }
    }
    if (!phone) {
      await page.goto(`/code/${extra.session.id}`);
      await expect(sibling).toHaveAttribute("aria-current", "page");
    }
  });

  test("a waiting row leads with its question and says where, at every density", async ({
    page,
    api,
    state,
  }) => {
    const [pending] = await api(
      "GET",
      `/api/interactions?sessionId=${state.sessions.question}&state=pending`,
    );
    for (const density of ["compact", "comfortable"]) {
      await densityPrefs(page, { density, densityFit: false });
      await page.goto("/code");
      const question = rowOf(page.getByTestId("navigator"), state.sessions.question);
      await expect(question.getByTestId("session-title")).toHaveText("Pick a fruit");
      await expect(question).toContainText("Question session");
      await expect(question).toContainText(state.hostName);
      // One tap opens the request itself, not only its session.
      await expect(question).toHaveAttribute(
        "href",
        `/code/${state.sessions.question}?interaction=${pending.id}`,
      );
    }
  });

  test("a short list uses the roomiest density that fits", async ({ page }) => {
    await densityPrefs(page, { density: "compact", densityFit: true });
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 1600 });
    await page.goto("/code");
    const nav = page.getByTestId("navigator");
    await expect(nav.getByTestId("session-row").first()).toBeVisible();
    await choose(page, "Needs you");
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
    await expect(nav.getByTestId("session-filters")).toHaveCount(0);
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
