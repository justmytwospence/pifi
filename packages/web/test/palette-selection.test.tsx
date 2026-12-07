// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { CommandPalette } from "../src/features/palette/CommandPalette";

const state = vi.hoisted(() => ({ send: vi.fn(async () => true), available: true }));
vi.mock("../src/features/palette/registry", () => ({
  usePalette: (
    select: (value: {
      open: boolean;
      setOpen: ReturnType<typeof vi.fn>;
      providers: object;
    }) => unknown,
  ) => select({ open: true, setOpen: vi.fn(), providers: {} }),
}));
vi.mock("../src/features/palette/useGlobalItems", () => ({ useGlobalItems: () => [] }));
vi.mock("../src/features/keymap/keymap", () => ({ useKeymap: () => ({ chordsOf: new Map() }) }));
vi.mock("../src/sync/store", () => ({
  useSyncStore: (select: (value: Record<string, object>) => unknown) =>
    select({
      sessions: {},
      attention: {},
      interactions: {},
      tasks: {},
      workspaces: {},
      projects: {},
    }),
}));
vi.mock("../src/features/desk", () => ({
  useOverseerState: () => ({ state: state.available ? { settings: { enabled: true } } : null }),
}));
vi.mock("../src/features/desk/useAsk", () => ({
  useAskPifi: () => ({ answer: null, ask: state.send, reset: vi.fn() }),
}));
vi.mock("../src/features/desk/DeskAnswer", () => ({
  DeskAnswer: () => null,
  useDeskAnswerRows: () => [],
}));
vi.mock("../src/features/palette/usePaletteFocus", () => ({
  usePaletteFocus: () => ({ onInputBlur: () => {} }),
}));
vi.mock("../src/components/ui/useFocusTrap", () => ({
  useFocusTrap: () => {},
  useScrollLock: () => {},
}));

afterEach(() => {
  cleanup();
  state.send.mockClear();
  state.available = true;
});

it("requires navigation or a click to ask on a miss and resets for each query", async () => {
  render(
    <MemoryRouter>
      <CommandPalette />
    </MemoryRouter>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "unmatched question" } });
  const fallback = screen.getByRole("option");
  expect(input.getAttribute("aria-activedescendant")).toBeNull();
  fireEvent.mouseMove(fallback);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
  fireEvent.change(input, { target: { value: "another miss" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
});

it("allows directly clicking the fallback", async () => {
  render(
    <MemoryRouter>
      <CommandPalette />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "unmatched click" } });
  fireEvent.click(screen.getByRole("option"));
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
});

it("allows explicit questions and keeps misses inert without Ask", async () => {
  state.available = false;
  render(
    <MemoryRouter>
      <CommandPalette />
    </MemoryRouter>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "unmatched" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state.send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "? question" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
});
