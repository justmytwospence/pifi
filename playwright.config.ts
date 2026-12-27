import { defineConfig } from "@playwright/test";
import { E2E_URL } from "./packages/web/e2e/state";

/**
 * Browser tests against the real stack (coordinator + an RPC and a PTY host agent + Pi with the
 * mock model), started by packages/web/e2e/global-setup.ts. Run `pnpm build` first.
 */
export default defineConfig({
  testDir: "packages/web/e2e",
  globalSetup: "./packages/web/e2e/global-setup.ts",
  globalTeardown: "./packages/web/e2e/global-teardown.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: process.env.SY_E2E_WORKERS ? Number(process.env.SY_E2E_WORKERS) : 4,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: E2E_URL,
    browserName: "chromium",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-1440x900", use: { viewport: { width: 1440, height: 900 } } },
    // Each spec runs at desktop; only layout-dependent specs repeat at the other sizes.
    {
      name: "compact-1024x768",
      testMatch: [
        "daily-loop.spec.ts",
        "code-desktop.spec.ts",
        "board-desktop.spec.ts",
        "navigator-header.spec.ts",
        "shared.spec.ts",
        "keyboard-layers.spec.ts",
        "keyboard-navigation.spec.ts",
        "workspace.spec.ts",
      ],
      use: { viewport: { width: 1024, height: 768 } },
    },
    {
      name: "mobile-390x844",
      testMatch: [
        "daily-loop.spec.ts",
        "board-mobile.spec.ts",
        "clients.spec.ts",
        "code-mobile.spec.ts",
        "navigator-header.spec.ts",
        "board-hierarchy.spec.ts",
        "board-navigation-regression.spec.ts",
        "shared.spec.ts",
        "adapter-development.spec.ts",
        "adapter-slots.spec.ts",
        "host-activity.spec.ts",
        "github-pr.spec.ts",
        "phase-three.spec.ts",
        "keyboard-layers.spec.ts",
        "keyboard-navigation.spec.ts",
        "workboard.spec.ts",
        "gestures.spec.ts",
        "power-tools.spec.ts",
        "families-phone.spec.ts",
        "phone-shell.spec.ts",
        "workspace.spec.ts",
      ],
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 3,
      },
    },
    {
      // An iPhone on its side: the rail-and-panes layout with little height.
      name: "landscape-852x393",
      testMatch: ["daily-loop.spec.ts", "phone-landscape.spec.ts", "workspace.spec.ts"],
      use: {
        viewport: { width: 852, height: 393 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 3,
      },
    },
    {
      name: "mobile-360x740",
      testMatch: ["daily-loop.spec.ts", "shared.spec.ts", "workspace.spec.ts"],
      use: {
        viewport: { width: 360, height: 740 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
  ],
});
