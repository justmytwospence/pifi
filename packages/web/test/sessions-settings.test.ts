// @vitest-environment happy-dom
import type { SessionLifecycleSettings } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseDays,
  parseMinutes,
  SessionsSection,
  SLEEP_HINT,
  syncedTexts,
} from "../src/features/settings/SessionsSection";

describe("parseDays", () => {
  it("accepts whole days from 0 to 365", () => {
    expect(parseDays("0")).toBe(0);
    expect(parseDays(" 7 ")).toBe(7);
    expect(parseDays("365")).toBe(365);
    for (const bad of ["", "-1", "366", "1.5", "x"]) expect(parseDays(bad)).toBeNull();
  });
});

describe("parseMinutes", () => {
  it("accepts whole minutes from 0 to a week", () => {
    expect(parseMinutes("0")).toBe(0);
    expect(parseMinutes(" 60 ")).toBe(60);
    expect(parseMinutes("10080")).toBe(10080);
    for (const bad of ["", "-1", "10081", "1.5", "x"]) expect(parseMinutes(bad)).toBeNull();
  });
});

describe("Settings › Sessions", () => {
  let saved: SessionLifecycleSettings;
  const fetcher = vi.fn<typeof fetch>();
  beforeEach(() => {
    saved = {
      archiveEndedAfterDays: 3,
      keepUnreadDays: 7,
      archiveWhenClosed: true,
      removeLandedWorktrees: false,
      sleepIdleAfterMinutes: 60,
    };
    fetcher.mockReset();
    fetcher.mockImplementation(async (url, init) => {
      if (String(url) === "/api/settings/sessions") {
        if (init?.method === "PUT") saved = { ...saved, ...JSON.parse(String(init.body)) };
        return Response.json(saved);
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("has three cards, with the sleep help", async () => {
    render(createElement(MemoryRouter, null, createElement(SessionsSection)));
    await screen.findByText("Archiving");
    expect(screen.getByText("Sleep")).toBeTruthy();
    expect(screen.getByText("Worktrees")).toBeTruthy();
    expect(screen.getByText(SLEEP_HINT)).toBeTruthy();
  });

  it("a switch does not reset edited numbers", async () => {
    render(createElement(MemoryRouter, null, createElement(SessionsSection)));
    const sleep = (await screen.findByLabelText(
      "Sleep idle sessions after (minutes)",
    )) as HTMLInputElement;
    const ended = screen.getByLabelText(
      "Archive stopped sessions after (days)",
    ) as HTMLInputElement;
    await waitFor(() => expect(sleep.value).toBe("60"));
    fireEvent.change(sleep, { target: { value: "15" } });
    // Another setting saves (and the saved settings come back) before the number is saved.
    fireEvent.click(
      screen.getByRole("switch", { name: /^Remove landed worktrees in every project/ }),
    );
    await waitFor(() => expect(saved.removeLandedWorktrees).toBe(true));
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: /^Remove landed worktrees in every project/ })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(sleep.value).toBe("15");
    // A field nobody touched follows what was saved.
    expect(ended.value).toBe("3");
    expect(saved.sleepIdleAfterMinutes).toBe(60);
  });

  it("edited fields keep their text; untouched ones take the saved value", () => {
    const t = (a: string, b: string, c: string) => ({
      archiveEndedAfterDays: a,
      keepUnreadDays: b,
      sleepIdleAfterMinutes: c,
    });
    expect(syncedTexts(t("", "", ""), null, t("3", "7", "60"))).toEqual(t("3", "7", "60"));
    expect(syncedTexts(t("3", "7", "15"), t("3", "7", "60"), t("4", "7", "60"))).toEqual(
      t("4", "7", "15"),
    );
  });
});
