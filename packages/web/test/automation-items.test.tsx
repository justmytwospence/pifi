// @vitest-environment happy-dom
import type { AutomationItem, AutomationItemView } from "@pifi/protocol";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ActivityView from "../src/features/automations/Activity";
import { GROUP_ORDER, GROUP_TITLE, ITEM_STATUS, ItemList } from "../src/features/automations/items";
import { useGlobalItems } from "../src/features/palette/useGlobalItems";
import { useSyncStore } from "../src/sync/store";

const now = "2026-11-02T10:00:00.000Z";

function item(id: string, patch: Partial<AutomationItemView> = {}): AutomationItemView {
  return {
    id,
    automationId: "a1",
    key: `key-${id}`,
    attempt: 1,
    projectId: "alpha",
    title: `Item ${id}`,
    subject: { kind: "project" },
    state: "running",
    stage: null,
    level: "pr",
    reached: "none",
    declaredBranch: null,
    hold: null,
    waitReason: null,
    note: null,
    occurrenceId: null,
    taskId: null,
    sessionId: null,
    hostId: null,
    branch: null,
    base: null,
    head: null,
    pullRequest: null,
    previewUrl: null,
    checks: null,
    costUsd: null,
    startedAt: null,
    endedAt: null,
    createdAt: now,
    updatedAt: now,
    automationName: "Overnight issues",
    projectName: "Alpha",
    ...patch,
  };
}

const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  cleanup();
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("ItemList", () => {
  it("has a status for every group's states", () => {
    expect(Object.keys(ITEM_STATUS)).toHaveLength(14);
    expect(GROUP_ORDER).toEqual([
      "ready",
      "needs_you",
      "in_progress",
      "failed",
      "held",
      "nothing",
      "landed",
    ]);
  });

  it("renders the groups in report order with their counts", () => {
    show(
      <ItemList
        items={[
          item("1", { state: "merged" }),
          item("2", { state: "running" }),
          item("3", { state: "held", hold: { code: "skip_label", message: "Has a skip label" } }),
          item("4", { state: "pr_open" }),
          item("5", { state: "queued" }),
          item("6", { state: "failed" }),
          item("7", { state: "needs_you" }),
          item("8", { state: "no_change" }),
          item("9", { state: "pushed" }),
        ]}
      />,
    );
    const sections = [...document.querySelectorAll<HTMLElement>("section[data-group]")];
    expect(sections.map((s) => s.dataset.group)).toEqual(GROUP_ORDER);
    expect(sections.map((s) => s.querySelector("h2")?.firstChild?.textContent)).toEqual(
      GROUP_ORDER.map((g) => GROUP_TITLE[g]),
    );
    const counts = Object.fromEntries(
      sections.map((s) => [
        s.dataset.group,
        s.querySelectorAll("[data-testid=automation-item]").length,
      ]),
    );
    expect(counts).toEqual({
      ready: 2,
      needs_you: 1,
      in_progress: 2,
      failed: 1,
      held: 1,
      nothing: 1,
      landed: 1,
    });
    expect(sections.map((s) => s.querySelector("h2")?.textContent)).toEqual([
      "Ready to review22 items",
      "Needs you11 item",
      "In progress22 items",
      "Failed11 item",
      "Held11 item",
      "Nothing to do11 item",
      "Landed11 item",
    ]);
  });

  it("leaves out groups with no items", () => {
    show(<ItemList items={[item("1", { state: "failed" })]} />);
    expect(document.querySelectorAll("section[data-group]")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: /Failed/ })).toBeTruthy();
  });

  it("links the pull request of a pr_open row and marks a draft", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "pr_open",
            branch: "12-fix-login",
            pullRequest: { number: 34, url: "https://github.com/acme/alpha/pull/34", draft: true },
          }),
          item("2", {
            state: "pr_open",
            pullRequest: { number: 35, url: "https://github.com/acme/alpha/pull/35", draft: false },
          }),
        ]}
      />,
    );
    const draft = screen.getByRole("link", { name: /PR #34/ });
    expect(draft.getAttribute("href")).toBe("https://github.com/acme/alpha/pull/34");
    expect(draft.textContent).toContain("draft");
    const ready = screen.getByRole("link", { name: /PR #35/ });
    expect(ready.getAttribute("href")).toBe("https://github.com/acme/alpha/pull/35");
    expect(ready.textContent).not.toContain("draft");
    expect(screen.getByText("12-fix-login")).toBeTruthy();
  });

  it("shows why a queued row is waiting", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "queued",
            waitReason: { code: "outside_hours", message: "Waiting for 23:00 (America/Denver)" },
          }),
        ]}
      />,
    );
    expect(screen.getByText("Waiting for 23:00 (America/Denver)")).toBeTruthy();
    expect(screen.getByText("Waiting to start")).toBeTruthy();
  });

  it("names the project and, when asked, the automation", () => {
    const { rerender } = show(<ItemList items={[item("1")]} />);
    expect(screen.getByText("Alpha")).toBeTruthy();
    rerender(
      <MemoryRouter>
        <ItemList items={[item("1")]} showAutomation />
      </MemoryRouter>,
    );
    expect(screen.getByText("Overnight issues · Alpha")).toBeTruthy();
  });

  it("offers another attempt only for a held item blocked from retrying", async () => {
    const onChanged = vi.fn();
    fetcher.mockResolvedValue(Response.json({}));
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          item("blocked", {
            state: "held",
            hold: { code: "retry_blocked", message: "Failed twice" },
          }),
          item("labelled", {
            state: "held",
            hold: { code: "skip_label", message: "Has a skip label" },
          }),
          item("failed", { state: "failed" }),
        ]}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "Allow another attempt" });
    expect(buttons).toHaveLength(1);
    expect(
      within(buttons[0]?.closest("article") as HTMLElement).getByText("Failed twice"),
    ).toBeTruthy();
    await act(async () => buttons[0]?.click());
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/automations/items/blocked/retry");
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe("POST");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("falls back to an unknown project name for items without one", () => {
    const { projectName: _name, automationName: _auto, ...plain } = item("1");
    show(<ItemList items={[plain as AutomationItem]} />);
    expect(screen.getByText("Unknown project")).toBeTruthy();
  });
});

describe("ActivityView", () => {
  it("mounts without re-rendering forever and shows the items and the error", async () => {
    fetcher.mockResolvedValue(
      Response.json({
        items: [item("1", { state: "pr_open", title: "Fix the login" })],
        errors: [
          {
            automationId: "a1",
            automationName: "Overnight issues",
            projectId: "alpha",
            projectName: "Alpha",
            message: "Could not read the issues",
            at: now,
          },
        ],
      }),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    show(<ActivityView />);
    expect(await screen.findByText("Fix the login")).toBeTruthy();
    expect(screen.getByText(/Could not read the issues/).textContent).toBe(
      "Overnight issues, Alpha: Could not read the issues",
    );
    expect(screen.getByTestId("activity-errors")).toBeTruthy();
    expect(errors.mock.calls.flat().join("\n")).not.toMatch(/getSnapshot|Maximum update depth/);
    errors.mockRestore();
    const [url] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/^\/api\/automations\/activity\?since=/);
  });

  it("shows an error state when the activity cannot load", async () => {
    fetcher.mockResolvedValue(
      Response.json({ error: { code: "internal", message: "Boom" } }, { status: 500 }),
    );
    show(<ActivityView />);
    expect(await screen.findByText("Could not load automation activity")).toBeTruthy();
  });
});

describe("palette", () => {
  it("has a Go to Automation activity action", () => {
    const palette = renderHook(() => ({ items: useGlobalItems(), location: useLocation() }), {
      wrapper: MemoryRouter,
    });
    const action = palette.result.current.items.find((i) => i.id === "action:automation-activity");
    expect(action?.title).toBe("Go to Automation activity");
    expect(action?.group).toBe("Actions");
    act(() => action?.run());
    expect(palette.result.current.location.pathname).toBe("/automations/activity");
  });
});
