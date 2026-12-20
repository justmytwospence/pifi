// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Screen } from "../src/components/ui/Screen";

const bp = vi.hoisted(() => ({ value: "mobile" }));
vi.mock("../src/app/useBreakpoint", () => ({
  useBreakpoint: () => bp.value,
  useCoarsePointer: () => false,
  useShortViewport: () => false,
}));

beforeEach(() => {
  bp.value = "mobile";
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.shell;
});

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("Screen on a phone", () => {
  it("a back with a target is a link, a back with a handler a button", () => {
    wrap(
      <Screen title="Session" back={{ label: "Back to sessions", to: "/code" }}>
        body
      </Screen>,
    );
    expect(screen.getByRole("link", { name: "Back to sessions" }).getAttribute("href")).toBe(
      "/code",
    );
    cleanup();
    const onBack = vi.fn();
    wrap(
      <Screen title="Changes" back={{ label: "Back to chat", onBack }}>
        body
      </Screen>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("draws its actions with their test ids", () => {
    const onPress = vi.fn();
    wrap(
      <Screen
        title="Board"
        actions={[{ id: "s", label: "Show search", icon: "S", testId: "search-btn", onPress }]}
      >
        body
      </Screen>,
    );
    fireEvent.click(screen.getByTestId("search-btn"));
    expect(onPress).toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Board" })).toBeTruthy();
  });

  it("a search opens under the bar, which keeps its buttons", () => {
    const onCancel = vi.fn();
    wrap(
      <Screen
        title="Sessions"
        actions={[{ id: "v", label: "View options", icon: "V" }]}
        search={{ field: <input aria-label="Search sessions" />, onCancel, cancelTestId: "cx" }}
      >
        body
      </Screen>,
    );
    expect(screen.getByRole("button", { name: "View options" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Search sessions" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("cx"));
    expect(onCancel).toHaveBeenCalled();
  });

  it("a large title is the screen's heading", () => {
    wrap(
      <Screen largeTitle title="Attention">
        body
      </Screen>,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Attention",
    ]);
  });
});

describe("Screen on a wide layout", () => {
  it("is a page header with the title and description", () => {
    bp.value = "desktop";
    wrap(
      <Screen title="Automations" description="Scheduled work">
        body
      </Screen>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Automations" })).toBeTruthy();
    expect(screen.getByText("Scheduled work")).toBeTruthy();
  });
});
