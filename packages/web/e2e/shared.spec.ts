import type { Page } from "@playwright/test";
import { createSession, expect, isMobile, test, uid, viewportOf } from "./support";

async function noHorizontalOverflow(
  page: Page,
): Promise<{ scrollWidth: number; innerWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    innerWidth: window.innerWidth,
  }));
}

/** Wait until the app has rendered its view (live sync connected, no loading spinner). */
async function settled(page: Page) {
  await expect(page.locator("#main")).toBeVisible();
  // Frames kept under the visible screen (hidden ancestors of a deep link) may still say Loading.
  await expect(page.getByText(/^Loading/).filter({ visible: true })).toHaveCount(0);
  await page.waitForTimeout(300);
}

test.describe("shared behavior", () => {
  test("no page scrolls horizontally", { tag: "@smoke" }, async ({ page, signIn, state }) => {
    await signIn();
    const paths = [
      "/code",
      `/code/${state.sessions.long}`,
      `/code/${state.sessions.question}`,
      `/code/${state.runningSessionId}`,
      "/projects",
      `/projects/${state.projectId}`,
      `/projects/${state.projectId}/worktrees/${state.rpcRelease.workspaceId}`,
      "/board",
      "/tasks",
      `/tasks/${state.tasks.review}`,
      `/tasks/${state.tasks.running}`,
      "/attention",
      "/queue",
      "/automations",
      `/automations/${state.automationId}`,
      "/automations/new",
      "/settings",
      "/settings/hosts",
      `/settings/hosts/${state.hostId}`,
      "/settings/clients",
      "/settings/projects",
      `/settings/projects/${state.projectId}`,
      "/settings/profiles",
      "/settings/adapters",
      "/settings/notifications",
      "/settings/diagnostics",
      "/more",
    ];
    const failures: string[] = [];
    for (const path of paths) {
      await page.goto(path);
      await settled(page);
      const m = await noHorizontalOverflow(page);
      if (m.scrollWidth > m.innerWidth)
        failures.push(`${path}: ${m.scrollWidth} > ${m.innerWidth}`);
      // Squeezed headings: a short title wrapping onto many lines means a flex sibling (header
      // actions) starved it of width instead of wrapping below it.
      const squeezed = await page.evaluate(() =>
        [...document.querySelectorAll("h1, h2, h3")]
          .filter((h) => {
            const el = h as HTMLElement;
            const text = (el.textContent ?? "").trim();
            if (!text || text.length > 40 || el.offsetParent === null) return false;
            const lh = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
            return el.getBoundingClientRect().height > lh * 2.5;
          })
          .map((h) => (h.textContent ?? "").trim()),
      );
      if (squeezed.length) failures.push(`${path}: squeezed heading ${squeezed.join(", ")}`);
    }
    expect(failures).toEqual([]);
  });

  test("transcript images fit the column", async ({ page, signIn, state }, info) => {
    await signIn();
    const sessionId = state.sessions.long;
    const images = [
      { sha256: "1".repeat(64), width: 1600, height: 3200 },
      { sha256: "2".repeat(64), width: 800, height: 400 },
      { sha256: "3".repeat(64), width: null, height: null },
    ];
    const createdAt = new Date().toISOString();
    // Deterministic PNGs: tall screenshot, landscape chart, small icon with no metadata.
    const pngs = await page.evaluate(() => {
      return [
        [1600, 3200],
        [800, 400],
        [96, 64],
      ].map(([width, height]) => {
        const canvas = document.createElement("canvas");
        canvas.width = width!;
        canvas.height = height!;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#4677aa";
        context.fillRect(0, 0, width!, height!);
        return canvas.toDataURL("image/png").split(",")[1]!;
      });
    });
    const media = (index: number) => ({
      sha256: images[index]!.sha256,
      mimeType: "image/png",
      bytes: 1024,
      width: images[index]!.width,
      height: images[index]!.height,
    });
    await page.route(`**/api/sessions/${sessionId}/transcript*`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const items: { order: number }[] = body.items;
      const order = (items.at(-1)?.order ?? 0) + 1;
      const extra = [
        {
          id: "itm_e2e_single_image",
          sessionId,
          order,
          at: createdAt,
          kind: "user",
          data: { text: "Single screenshot fixture", images: 1, media: [media(0)] },
        },
        {
          id: "itm_e2e_images_message",
          sessionId,
          order: order + 1,
          at: createdAt,
          kind: "user",
          data: { text: "Image gallery fixture", images: 3, media: [media(0), media(1), media(2)] },
        },
        {
          id: "itm_e2e_images_tool",
          sessionId,
          order: order + 2,
          at: createdAt,
          kind: "tool",
          data: {
            toolCallId: "e2e-image-tool",
            name: "image fixture",
            status: "ok",
            args: {},
            summary: "Image fixture",
            output: "",
            startedAt: createdAt,
            durationMs: 1,
            card: null,
            adapterId: null,
            media: [media(0), media(1)],
          },
        },
      ];
      await route.fulfill({ response, json: { ...body, items: [...items, ...extra] } });
    });
    for (const [index, image] of images.entries()) {
      await page.route(`**/api/sessions/${sessionId}/media/${image.sha256}*`, (route) =>
        route.fulfill({ contentType: "image/png", body: Buffer.from(pngs[index]!, "base64") }),
      );
    }
    await page.goto(`/code/${sessionId}`);
    const single = page
      .locator("[data-user-message]")
      .filter({ hasText: "Single screenshot fixture" });
    const message = page
      .locator("[data-user-message]")
      .filter({ hasText: "Image gallery fixture" });
    const rendered = message.locator("img");
    await expect(rendered).toHaveCount(3);
    await expect(rendered.nth(0)).toHaveAttribute("alt", "Attached image (1 of 3)");
    await expect(rendered.nth(2)).toHaveAttribute("alt", "Attached image (3 of 3)");
    const tool = page.getByTestId("tool-row").filter({ hasText: "Image fixture" });
    await expect(tool.locator("img")).toHaveCount(2);
    for (const screenshot of [single.locator("img"), tool.locator("img").first()]) {
      const metrics = await screenshot.evaluate((img) => ({
        width: img.getBoundingClientRect().width,
        height: img.getBoundingClientRect().height,
        parentWidth: img.parentElement!.parentElement!.getBoundingClientRect().width,
      }));
      expect(Math.abs(metrics.width - metrics.parentWidth)).toBeLessThan(1);
      expect(metrics.height).toBeGreaterThan((await page.evaluate(() => innerHeight)) * 0.7);
      expect(metrics.height / metrics.width).toBeCloseTo(2, 1);
    }
    const messageButtons = message.getByRole("button", { name: "Open image" });
    const firstTwo = await Promise.all([
      messageButtons.nth(0).boundingBox(),
      messageButtons.nth(1).boundingBox(),
    ]);
    expect(Math.abs(firstTwo[0]!.y - firstTwo[1]!.y)).toBeLessThanOrEqual(1);
    expect(firstTwo[1]!.x).toBeGreaterThan(firstTwo[0]!.x);
    expect(Math.abs(firstTwo[0]!.width - firstTwo[1]!.width)).toBeLessThan(1);
    const icon = rendered.nth(2);
    await icon.scrollIntoViewIfNeeded();
    await expect(icon).toHaveJSProperty("naturalWidth", 96);
    await expect(icon).toHaveCSS("width", "96px");
    await expect(icon).toHaveCSS("height", "64px");

    const toolButtons = tool.getByRole("button", { name: "Open image" });
    const [first, second] = await Promise.all([
      toolButtons.nth(0).boundingBox(),
      toolButtons.nth(1).boundingBox(),
    ]);
    expect(second!.y).toBeGreaterThan(first!.y + first!.height);
    expect(second!.x).toBe(first!.x);
    expect(second!.width).toBe(first!.width);
    const overflow = await noHorizontalOverflow(page);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

    await messageButtons.first().click();
    if (isMobile(info)) {
      await expect(page.getByRole("button", { name: "Rotate" })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("dialog", { name: "Image", exact: true })).toHaveCount(0);
    } else {
      await expect(page.getByRole("tab", { name: /image-1111111\.png/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(
        page.getByTestId("document-view").getByRole("button", { name: "Download" }),
      ).toBeVisible();
    }
  });

  test("the rail lists every destination at one width, each labeled @smoke", async ({
    page,
    signIn,
  }, info) => {
    test.skip(viewportOf(info) === "mobile", "The rail is not shown on mobile");
    await signIn();
    // A rail left expanded by an older version is the same narrow one.
    await page.addInitScript(() => {
      const saved = JSON.parse(localStorage.getItem("pifi:prefs") ?? '{"state":{},"version":3}');
      saved.state.railExpanded = true;
      localStorage.setItem("pifi:prefs", JSON.stringify(saved));
    });
    await page.goto("/projects");
    await settled(page);
    const rail = page.getByRole("navigation", { name: "Primary" });
    const mainX = async () => (await page.locator("#main").boundingBox())!.x;
    const before = await mainX();
    expect(before).toBeLessThanOrEqual(80);
    const items = rail.getByRole("listitem").getByRole("link");
    const names = [
      ...["Sessions", "Projects", "Activity", "Board", "Automations"],
      ...["Tasks", "Queue", "Time", "Settings"],
    ];
    await expect(items).toHaveCount(names.length);
    for (const [i, name] of names.entries()) {
      await items.nth(i).scrollIntoViewIfNeeded();
      await expect(items.nth(i)).toHaveAccessibleName(new RegExp(`^${name}\\b`));
      await expect(items.nth(i)).toBeInViewport({ ratio: 0.9 });
      const label = items.nth(i).getByText(name === "Automations" ? "Auto" : name, { exact: true });
      // Whole, not cut off by the narrow rail.
      expect(await label.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    }
    await expect(rail.getByRole("link", { name: "More" })).toHaveCount(0);
    await expect(rail.getByRole("button", { name: /navigation labels/ })).toHaveCount(0);
    await expect(items.nth(1)).toHaveAttribute("aria-current", "page");
    await page.goto("/board");
    await settled(page);
    await expect(items.nth(3)).toHaveAttribute("aria-current", "page");
    // The phone's More page is Settings here.
    await page.goto("/more");
    await expect(page).toHaveURL(/\/settings/);
    expect(await mainX()).toBe(before);
  });

  test("a failed route chunk reloads the page once", async ({ page, signIn }, info) => {
    test.skip(info.project.name !== "desktop-1440x900", "desktop project only");
    await signIn();
    await page.goto("/code");
    await settled(page);
    // Projects is fetched ahead in idle time; the chunk to lose is the one Queue asks for.
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      (window as unknown as { __m: number }).__m = 1;
    });
    let aborted = false;
    await page.route(/\/assets\/.*\.js$/, (route) => {
      if (aborted) return route.continue();
      aborted = true;
      return route.abort();
    });
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link", { name: "Queue" })
      .click();
    await expect(page.getByRole("heading", { name: "Queue", exact: true })).toBeVisible();
    expect(aborted).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __m?: number }).__m)).toBeUndefined();
  });

  test("drafts survive navigation and reload", async ({ page, signIn, state }, info) => {
    await signIn();
    await page.goto(`/code/${state.sessions.long}`);
    const box = page.getByLabel("Message to Pi");
    const draft = `Unsent draft ${uid(info)}\nwith two lines`;
    await box.fill(draft);

    // Navigate away through the app's navigation, then come back (on mobile the bottom nav
    // is hidden while composing, so leave the composer first).
    await box.blur();
    if (isMobile(info)) await page.getByRole("link", { name: "Back to sessions" }).click();
    const nav = page.getByRole("navigation", { name: "Primary" });
    if (isMobile(info)) {
      await nav.getByRole("link", { name: "More" }).click();
      await page
        .getByRole("main")
        .getByRole("link", { name: /^Board\b/ })
        .click();
    } else await nav.getByRole("link", { name: "Board" }).click();
    await expect(page.getByTestId("workboard")).toBeVisible();
    await page.goBack();
    if (isMobile(info)) {
      await expect(page).toHaveURL(/\/more$/);
      await page.goBack();
    }
    // Back replaced the session with the list, so reopen the session from it.
    if (isMobile(info)) {
      await page
        .locator(`[data-testid="session-row"][href="/code/${state.sessions.long}"]`)
        .click();
    }
    await expect(page.getByLabel("Message to Pi")).toHaveValue(draft);

    await page.reload();
    await expect(page.getByLabel("Message to Pi")).toHaveValue(draft);

    // Another session has its own (empty) draft.
    await page.goto(`/code/${state.rpcRelease.sessionId}`);
    await expect(page.getByLabel("Message to Pi")).toHaveValue("");
    await page.goto(`/code/${state.sessions.long}`);
    await expect(page.getByLabel("Message to Pi")).toHaveValue(draft);
    await page.getByLabel("Message to Pi").fill("");
  });

  test("deep links survive the enrollment redirect and reconnect", async ({
    page,
    context,
    api,
    state,
  }) => {
    const pending: any[] = await api(
      "GET",
      `/api/interactions?sessionId=${state.sessions.question}&state=pending`,
    );
    const interactionId = pending[0].id as string;
    const deepLink = `/code/${state.sessions.question}?interaction=${interactionId}`;

    // Not enrolled: the app redirects to /enroll (sign-in) and remembers the link.
    await page.goto(deepLink);
    await expect(page).toHaveURL(/\/sign-in\?next=/);
    await expect(page.getByText("Sign in to PiFi")).toBeVisible();

    // Open an enrollment link (as from a QR code on another device).
    const e = await api<{ token: string }>("POST", "/api/devices/enrollments");
    await page.goto(`/sign-in#token=${e.token}`);
    await expect(page.getByTestId("signin-link")).toBeVisible();
    // The token is kept out of the address bar.
    await expect.poll(() => page.url()).not.toContain(e.token);
    await page.getByTestId("signin-link").click();
    await expect(page).toHaveURL(new RegExp(`${deepLink.replace("?", "\\?")}$`));
    const card = page.locator(`[id$="${interactionId}"]`).first();
    await expect(page.getByTestId("interaction-card").first()).toBeVisible();
    await expect(card).toBeVisible();
    expect((await context.cookies()).some((c) => c.name === "pifi_device" && c.httpOnly)).toBe(
      true,
    );

    // Lose the connection: last known data stays, then live sync resumes on the same link.
    await context.setOffline(true);
    await expect(
      page.getByRole("status").filter({ hasText: /Offline|Reconnecting/ }),
    ).toBeVisible();
    await expect(page.getByTestId("interaction-card").first()).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByRole("status").filter({ hasText: /Offline|Reconnecting/ })).toHaveCount(
      0,
      {
        timeout: 20_000,
      },
    );
    await expect(page).toHaveURL(new RegExp(`${deepLink.replace("?", "\\?")}$`));
    await expect(page.getByTestId("interaction-card").first()).toBeVisible();

    // A reload reconnects with the cookie and keeps the deep link.
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`${deepLink.replace("?", "\\?")}$`));
    await expect(page.getByTestId("interaction-card").first()).toBeVisible();
  });

  test("a device can be renamed in Settings › Clients", async ({ page, signIn }, info) => {
    test.skip(info.project.name !== "desktop-1440x900", "desktop project only");
    await signIn();
    await page.goto("/settings/clients");
    await settled(page);
    await page.getByTestId("device-rename").first().click();
    await page.getByLabel("Device name").fill("Renamed browser");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Renamed browser").first()).toBeVisible();

    // Toasts sit bottom-right on desktop, clear of the content.
    const toast = page.getByRole("status").filter({ hasText: "Renamed to Renamed browser" });
    await expect(toast).toBeVisible();
    const box = (await toast.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x + box.width).toBeGreaterThan(viewport.width - 40);
    expect(box.y + box.height).toBeGreaterThan(viewport.height - 40);
  });

  test("focus returns to the trigger after a drawer or sheet closes", async ({
    page,
    signIn,
    state,
  }, info) => {
    await signIn();
    await page.goto("/tasks");
    await expect(page.getByTestId("board")).toBeVisible();

    // Filters: a dialog on desktop, a bottom sheet on mobile.
    const filters = page.getByRole("button", { name: "Filters" });
    await filters.click();
    const sheet = page.getByRole("dialog", { name: "Filter tasks" });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(":focus")).toHaveCount(1);
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(filters).toBeFocused();

    // New task, closed with Escape.
    const newTask = page.getByRole("button", { name: "New task" }).first();
    await newTask.click();
    const form = page.getByTestId("new-task-form");
    await expect(form).toBeVisible();
    await expect(form.getByLabel("Title")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(newTask).toBeFocused();

    if (!isMobile(info)) {
      // The task drawer returns focus to the card that opened it.
      const open = page.locator(`[data-card-open="${state.tasks.backlog}"]`);
      await open.focus();
      await page.keyboard.press("Enter");
      const drawer = page.getByRole("dialog", { name: "Plan the onboarding flow" });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator(":focus")).toHaveCount(1);
      await drawer.getByRole("button", { name: "Close" }).click();
      await expect(drawer).toHaveCount(0);
      await expect(open).toBeFocused();
    } else {
      // The Move task sheet returns focus to its button.
      await page.goto(`/tasks/${state.tasks.backlog}`);
      const move = page.getByRole("button", { name: "Move task" });
      await move.click();
      const moveSheet = page.getByRole("dialog", { name: "Move task" });
      await expect(moveSheet).toBeVisible();
      await expect(moveSheet.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(moveSheet).toHaveCount(0);
      await expect(move).toBeFocused();
    }
  });

  test("status chips have text", async ({ page, signIn, state }) => {
    await signIn();
    let total = 0;
    for (const path of [
      `/code/${state.sessions.question}`,
      `/code/${state.runningSessionId}`,
      `/tasks/${state.tasks.running}`,
      "/queue",
      "/attention",
      "/settings/hosts",
      `/automations/${state.automationId}`,
    ]) {
      await page.goto(path);
      await settled(page);
      const chips = await page.locator("[data-status-chip]").evaluateAll((els) =>
        els.map((el) => ({
          text: (el.textContent ?? "").trim(),
          icon: !!el.querySelector("svg"),
          visible: (el as HTMLElement).getClientRects().length > 0,
        })),
      );
      const visible = chips.filter((c) => c.visible);
      total += visible.length;
      for (const c of visible) {
        expect(c.text, `status chip on ${path}`).not.toBe("");
        expect(c.icon, `status chip icon on ${path}`).toBe(true);
      }
    }
    expect(total).toBeGreaterThan(3);
  });

  test("automation preview uses the saved or the draft endpoint", async ({
    page,
    signIn,
    state,
  }) => {
    await signIn();
    await page.goto(`/automations/${state.automationId}`);
    const preview = page.getByTestId("automation-preview");
    await expect(preview).toBeVisible();

    const saved = page.waitForRequest((r) =>
      r.url().includes(`/api/automations/${state.automationId}/preview`),
    );
    await preview.getByRole("button", { name: "Preview resulting task" }).click();
    expect((await saved).method()).toBe("GET");
    await expect(preview.getByRole("heading", { name: "Check dependencies" })).toBeVisible();
    await expect(preview.getByText("Could not preview")).toHaveCount(0);

    // An unsaved edit previews the draft.
    await page.getByLabel("Task title").fill("Check dependencies (draft)");
    await expect(
      preview.getByText("The form changed since this preview.", { exact: false }),
    ).toBeVisible();
    const draft = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith("/api/automations/preview"),
    );
    await preview.getByRole("button", { name: "Preview resulting task" }).click();
    await draft;
    await expect(
      preview.getByRole("heading", { name: "Check dependencies (draft)" }),
    ).toBeVisible();
  });

  test("Activity: Dismiss moves an item from Open to Dismissed", async ({
    page,
    signIn,
    api,
    state,
  }, info) => {
    await signIn();
    const title = `Dismiss me ${uid(info)}`;
    const id = await createSession(
      api,
      state,
      title,
      "ASK-FRUIT please",
      (s) => s.runtime === "waiting_input",
    );
    const requestOf = async (sessionId: string) =>
      (await api<any[]>("GET", `/api/interactions?sessionId=${sessionId}`))[0];
    const request = await requestOf(id);
    await page.goto("/attention");
    await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
    const show = page.getByRole("radiogroup", { name: "Show" });
    await expect(show.getByRole("radio", { name: "Open" })).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByText("Answer here; the answer goes to the same runtime question."),
    ).toHaveCount(0);
    const rows = page.getByTestId("attention-row").filter({ hasText: title });
    await rows.first().click();
    const item = page.getByRole("article").filter({ hasText: title }).first();
    await expect(item).toBeVisible();
    // The request is answered in its session: here is the way to it, not a second form.
    await expect(item.getByRole("link", { name: "Answer in session" })).toHaveAttribute(
      "href",
      `/code/${id}?interaction=${request.id}`,
    );
    await expect(item.getByRole("radio")).toHaveCount(0);
    await item.getByRole("button", { name: "Dismiss" }).click();
    await expect(rows).toHaveCount(0);
    await expect.poll(async () => (await requestOf(id)).state).toBe("pending");
    // On the phone the next item takes its place in the sheet; close it to see the list.
    if (isMobile(info)) await page.getByRole("button", { name: "Close" }).click();
    await show.getByRole("radio", { name: "Dismissed" }).click();
    await expect(rows.first()).toContainText("Dismissed");
    await show.getByRole("radio", { name: "History" }).click();
    await expect(page.getByTestId("attention-history")).toBeVisible();
  });

  test("settings index: desktop opens Hosts, mobile lists grouped sections", async ({
    page,
    signIn,
  }, info) => {
    await signIn();
    await page.goto("/settings");
    const nav = page.getByTestId("settings-nav");
    if (isMobile(info)) {
      for (const g of ["Workspace", "Infrastructure", "Access", "This device"]) {
        await expect(nav.getByRole("heading", { name: g, exact: true })).toBeVisible();
      }
      await nav.getByRole("link", { name: /^Hosts/ }).click();
      await expect(page).toHaveURL(/\/settings\/hosts$/);
      await page.getByRole("link", { name: "Back to Settings" }).click();
      await expect(page).toHaveURL(/\/settings$/);
    } else {
      await expect(page).toHaveURL(/\/settings\/hosts$/);
      await expect(nav.getByRole("link", { name: "Hosts" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(nav.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
    }
  });
});
