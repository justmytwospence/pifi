// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerKeyboardLayer } from "../src/components/ui/keyboardLayers";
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

describe("Screen in the native app", () => {
  it("draws no bars, reports them, and takes the app's taps", async () => {
    document.documentElement.dataset.shell = "native";
    const messages: { type: string; chrome?: { title: string; actions: { id: string }[] } }[] = [];
    (window as unknown as { webkit: unknown }).webkit = {
      messageHandlers: {
        pifi: {
          postMessage: async (m: (typeof messages)[number]) => {
            messages.push(m);
            return null;
          },
        },
      },
    };
    const onPress = vi.fn();
    const { rerender } = wrap(
      <Screen title="Session" actions={[{ id: "x", label: "More", icon: "M", onPress }]}>
        body
      </Screen>,
    );
    expect(document.querySelector("header")).toBeNull();
    const last = () => messages.filter((m) => m.type === "screen").at(-1)?.chrome;
    expect(last()?.title).toBe("Session");
    expect(last()?.actions.map((a) => a.id)).toEqual(["x"]);
    (window as unknown as { pifiScreen: { action(id: string): void } }).pifiScreen.action("x");
    expect(onPress).toHaveBeenCalled();
    rerender(
      <MemoryRouter>
        <Screen title="Session">
          <Screen title="Diff">inner</Screen>
        </Screen>
      </MemoryRouter>,
    );
    expect(last()?.title).toBe("Diff");
    rerender(
      <MemoryRouter>
        <Screen title="Session">body</Screen>
      </MemoryRouter>,
    );
    expect(last()?.title).toBe("Session");
    // The app's scrim closes the top overlay.
    const onEscape = vi.fn();
    const off = registerKeyboardLayer({
      root: { current: document.body },
      onEscape,
      trapsFocus: true,
    });
    (window as unknown as { pifiScreen: { dismiss(): void } }).pifiScreen.dismiss();
    expect(onEscape).toHaveBeenCalled();
    off();
    delete (window as unknown as { webkit?: unknown }).webkit;
  });
});
