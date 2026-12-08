/**
 * Captures the site's product screenshots from the seeded demo (demo-stack.ts), never from a real
 * deployment. Run `pnpm build` at the repository root, then `node site/capture/capture.ts` (or
 * `pnpm --dir site capture`). It writes light and dark PNGs to site/src/assets/screens/, which the
 * site optimizes at build time.
 *
 * SY_DEMO_URL and SY_DEMO_TOKEN capture from a demo that is already running instead.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { context, type Device, type Scheme } from "./browser.ts";
import { type Demo, startDemo } from "./demo-stack.ts";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.SY_CAPTURE_OUT ?? join(here, "..", "src", "assets", "screens");

interface Shot {
  name: string;
  device: Device;
  path: (demo: Pick<Demo, "sessions">) => string;
  /** Wait for this text before the screenshot. */
  ready: string;
  prepare?: (page: Page) => Promise<void>;
  /** Screenshot only this element. */
  element?: string;
}

const hideStrayCards = async (page: Page) => {
  // Ask PiFi's own session shows on the Board as a card named "PiFi"; the screenshots show work.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("h3, [data-testid='card-title'], a, span, div")) {
      if (el.children.length === 0 && el.textContent === "PiFi")
        el.closest("li, article, [role='listitem'], [draggable]")?.remove();
    }
  });
};

const seen = (page: Page, text: string) =>
  page.getByText(text).locator("visible=true").first().waitFor();

const openTab = async (page: Page, name: string) => {
  await page.getByText(name, { exact: true }).first().click();
};

const SHOTS: Shot[] = [
  {
    name: "sessions",
    device: "desktop",
    path: (d) => `/code/${d.sessions.a11y}`,
    ready: "Done, and the pull request is open.",
  },
  {
    name: "terminal",
    device: "desktop",
    path: (d) => `/code/${d.sessions.retry}`,
    ready: "Submit answers",
    prepare: async (page) => {
      await page.getByRole("radio", { name: "Terminal" }).click();
      await page.locator(".xterm-screen").waitFor();
      const fit = page.getByRole("button", { name: "Fit to this screen" });
      if (await fit.isVisible()) await fit.click();
      await page.getByText("navigate").first().waitFor();
      await page.waitForTimeout(1500);
    },
    element: '[data-testid="conversation"]',
  },
  {
    name: "board",
    device: "desktop",
    path: () => "/board",
    ready: "Add Apple Pay to checkout",
    prepare: hideStrayCards,
  },
  {
    name: "question",
    device: "desktop",
    path: (d) => `/code/${d.sessions.retry}`,
    ready: "Submit answers",
  },
  {
    name: "phone-question",
    device: "phone",
    path: (d) => `/code/${d.sessions.retry}`,
    ready: "Submit answers",
    prepare: async (page) => {
      await page.getByText("Three times", { exact: true }).click();
      await page.getByText("Submit answers").scrollIntoViewIfNeeded();
    },
  },
  {
    name: "phone-board",
    device: "phone",
    path: () => "/board",
    ready: "Retry declined card",
    prepare: hideStrayCards,
  },
  { name: "phone-sessions", device: "phone", path: () => "/code", ready: "Render invoices as PDF" },
  {
    name: "inspector-files",
    device: "desktop",
    path: (d) => `/code/${d.sessions.a11y}`,
    ready: "Done, and the pull request is open.",
    prepare: async (page) => {
      await openTab(page, "Files");
      await page.getByRole("treeitem", { name: /^src/ }).first().click();
      await page.getByRole("treeitem", { name: /^cart/ }).first().click();
      await page
        .getByRole("treeitem", { name: /focus-trap\.ts/ })
        .first()
        .click();
      await seen(page, "trapFocus");
    },
  },
  {
    name: "inspector-history",
    device: "desktop",
    path: (d) => `/code/${d.sessions.a11y}`,
    ready: "Done, and the pull request is open.",
    prepare: async (page) => {
      await openTab(page, "History");
      await page.getByText("All branches", { exact: true }).click();
      await seen(page, "feat: start storefront");
    },
  },
  {
    name: "inspector-pr",
    device: "desktop",
    path: (d) => `/code/${d.sessions.a11y}`,
    ready: "Done, and the pull request is open.",
    prepare: async (page) => {
      await openTab(page, "PR");
      await seen(page, "keep focus inside the open drawer");
    },
  },
  {
    name: "adapter",
    device: "desktop",
    path: (d) => `/code/${d.sessions.pdf}`,
    ready: "Updated the checklist",
    prepare: async (page) => {
      await page.getByText("Checklist", { exact: true }).last().click();
      await seen(page, "Print the HTML to PDF");
    },
  },
  {
    name: "ask",
    device: "desktop",
    path: () => "/ask",
    ready: "Three things need you",
  },
  {
    name: "phone-ask",
    device: "phone",
    path: () => "/ask",
    ready: "Three things need you",
  },
  {
    name: "keymap",
    device: "desktop",
    path: (d) => `/code/${d.sessions.a11y}`,
    ready: "Done, and the pull request is open.",
    prepare: async (page) => {
      await page.keyboard.press("Alt+Space");
      await page.getByText("Esc closes").waitFor();
    },
  },
  {
    name: "palette",
    device: "desktop",
    path: () => "/code",
    ready: "Render invoices as PDF",
    prepare: async (page) => {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      await page.getByPlaceholder("Search sessions, tasks, settings and actions").fill("retry");
      await page.waitForTimeout(500);
    },
  },
];

/** True when the new capture differs from the committed file by more than 0.1% of its pixels. */
export function changed(oldPath: string, next: Buffer): boolean {
  if (!existsSync(oldPath)) return true;
  const a = PNG.sync.read(readFileSync(oldPath));
  const b = PNG.sync.read(next);
  if (a.width !== b.width || a.height !== b.height) return true;
  const diff = pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 });
  return diff / (a.width * a.height) > 0.001;
}

async function main() {
  const external = process.env.SY_DEMO_URL;
  const demo: Demo = external
    ? ({
        url: external,
        adminToken: process.env.SY_DEMO_TOKEN ?? "",
        sessions: JSON.parse(process.env.SY_DEMO_SESSIONS ?? "{}"),
        stop: async () => {},
      } as Demo)
    : await startDemo();
  // Every page reads the same moment, a moment after the demo was seeded.
  const frozenAt = Date.now() + 1000;
  const only = process.argv.slice(2);
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const scheme of ["light", "dark"] as Scheme[]) {
      for (const shot of SHOTS) {
        if (only.length && !only.includes(shot.name)) continue;
        const ctx = await context(
          browser,
          demo.url,
          demo.adminToken,
          shot.device,
          scheme,
          {},
          frozenAt,
        );
        const page = await ctx.newPage();
        await page.goto(shot.path(demo));
        await page
          .getByText(shot.ready)
          .locator("visible=true")
          .first()
          .waitFor({ timeout: 20_000 });
        await shot.prepare?.(page);
        await page.waitForTimeout(600);
        const file = join(out, `${shot.name}-${scheme}.png`);
        const png = shot.element
          ? await page.locator(shot.element).screenshot()
          : await page.screenshot();
        if (changed(file, png)) {
          writeFileSync(file, png);
          console.log(`[capture] updated ${shot.name}-${scheme}`);
        } else {
          console.log(`[capture] kept ${shot.name}-${scheme}`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    await demo.stop();
  }
}

await main();
