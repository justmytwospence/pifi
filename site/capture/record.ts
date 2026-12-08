/**
 * Records the walkthrough clips on the landing page from the seeded demo (demo-stack.ts): short
 * WebM videos of real interactions, each with a WebVTT caption track. Run `pnpm build` at the
 * repository root, then `pnpm --dir site record` (optionally with clip names). Clips go to
 * site/public/media/. Dark theme only, to keep the repository small; each clip starts its own demo
 * because some of them change it.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { context, type Device } from "./browser.ts";
import { type Demo, startDemo } from "./demo-stack.ts";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.env.SY_RECORD_OUT ?? join(here, "..", "public", "media");

interface Step {
  /** Shown as the caption while the step plays. */
  caption: string;
  run(page: Page, demo: Demo): Promise<void>;
}

interface Clip {
  name: string;
  device: Device;
  path: (demo: Demo) => string;
  /** Wait for this text before the first step. */
  ready: string;
  steps: Step[];
}

/** Time for a viewer to read a caption and see the result before the next step starts. */
const HOLD_MS = 1400;

const visible = (page: Page, text: string) => page.getByText(text).locator("visible=true").first();

const CLIPS: Clip[] = [
  {
    name: "answer",
    device: "phone",
    path: (d) => `/code/${d.sessions.retry}`,
    ready: "Submit answers",
    steps: [
      { caption: "Pi asks a question while you are away from your desk", run: async () => {} },
      {
        caption: "Answer it with one tap, from any client",
        run: async (page) => {
          await page.getByText("Three times", { exact: true }).click();
        },
      },
      {
        caption: "Submit, and the agent carries on",
        run: async (page) => {
          await page.getByText("Submit answers").click();
          await visible(page, "Wiring it in with your choice now.").waitFor({ timeout: 30_000 });
        },
      },
    ],
  },
  {
    name: "start",
    device: "desktop",
    path: () => "/board",
    ready: "Add Apple Pay to checkout",
    steps: [
      { caption: "An issue assigned to you waits on the Board", run: async () => {} },
      {
        caption: "Start it: PiFi makes the branch, its worktree and a session",
        run: async (page) => {
          const title = page.getByRole("button", {
            name: "Add Apple Pay to checkout",
            exact: true,
          });
          await title.hover();
          await page
            .locator(
              "xpath=//button[starts-with(@aria-label,'Start')][ancestor::*[contains(@class,'group/card')][.//span[text()='Add Apple Pay to checkout']]]",
            )
            .click();
          await page.waitForURL(/\/code\//);
        },
      },
      {
        caption: "Tell it what to do; it works in its own worktree",
        run: async (page) => {
          const box = page.getByPlaceholder(/Message Pi/);
          await box.click();
          await box.pressSequentially("Add Apple Pay to checkout (#41).", { delay: 40 });
          await page.keyboard.press("Enter");
          await visible(page, "Apple Pay is wired into checkout").waitFor({ timeout: 45_000 });
        },
      },
      {
        caption: "Review what it changed, file by file",
        run: async (page) => {
          await page.getByText("Files", { exact: true }).first().click();
          await page.getByRole("treeitem", { name: /^src/ }).first().click();
          await page
            .getByRole("treeitem", { name: /^checkout/ })
            .first()
            .click();
          await page
            .getByRole("treeitem", { name: /apple-pay\.ts/ })
            .first()
            .click();
          await visible(page, "payWithApplePay").waitFor();
        },
      },
    ],
  },
  {
    name: "keyboard",
    device: "desktop",
    path: () => "/code",
    ready: "Render invoices as PDF",
    steps: [
      {
        caption: "Move between sessions without the mouse",
        run: async (page) => {
          await page.keyboard.press("Control+j");
          await page.waitForTimeout(700);
          await page.keyboard.press("Control+j");
        },
      },
      {
        caption: "Alt+Space opens the leader menu",
        run: async (page) => {
          await page.keyboard.press("Alt+Space");
          await visible(page, "Esc closes").waitFor();
        },
      },
      {
        caption: "The palette finds any session, issue or project",
        run: async (page) => {
          await page.keyboard.press("Escape");
          await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
          const box = page.getByPlaceholder("Search sessions, tasks, settings and actions");
          await box.waitFor();
          await box.pressSequentially("retry", { delay: 120 });
        },
      },
    ],
  },
];

const stamp = (ms: number) => {
  const t = new Date(ms).toISOString().slice(11, 23);
  return t;
};

async function record(clip: Clip): Promise<void> {
  const demo = await startDemo();
  const tmp = mkdtempSync(join(tmpdir(), "pifi-clip-"));
  const browser = await chromium.launch();
  try {
    const size =
      clip.device === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const ctx = await context(browser, demo.url, demo.adminToken, clip.device, "dark", {
      deviceScaleFactor: 1,
      recordVideo: { dir: tmp, size },
    });
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto(clip.path(demo));
    await visible(page, clip.ready).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    const cues: string[] = [];
    let n = 1;
    for (const step of clip.steps) {
      const start = Date.now() - t0;
      await step.run(page, demo);
      await page.waitForTimeout(HOLD_MS);
      cues.push(`${n++}\n${stamp(start)} --> ${stamp(Date.now() - t0)}\n${step.caption}\n`);
    }
    const video = page.video();
    await ctx.close();
    mkdirSync(out, { recursive: true });
    renameSync((await video?.path()) as string, join(out, `${clip.name}.webm`));
    writeFileSync(join(out, `${clip.name}.vtt`), `WEBVTT\n\n${cues.join("\n")}`);
    console.log(`[record] ${clip.name}`);
  } finally {
    await browser.close();
    await demo.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2);
for (const clip of CLIPS) if (!only.length || only.includes(clip.name)) await record(clip);
