// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CommandPalette } from "../src/features/palette/CommandPalette";

const state = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../src/features/palette/registry", () => ({
  usePalette: (
    select: (value: {
      open: boolean;
      setOpen: ReturnType<typeof vi.fn>;
      providers: object;
    }) => unknown,
  ) => select({ open: true, setOpen: vi.fn(), providers: {} }),
}));
vi.mock("../src/features/palette/useGlobalItems", () => ({
  useGlobalItems: () => [{ id: "a", title: "Alpha", group: "Actions", run: state.run }],
}));
vi.mock("../src/features/keymap/keymap", () => ({ useKeymap: () => ({ chordsOf: new Map() }) }));
vi.mock("../src/sync/store", () => ({
  useSyncStore: (select: (value: Record<string, object>) => unknown) =>
    select({ sessions: {}, attention: {}, interactions: {} }),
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
  state.run.mockClear();
});

it("shows No results for a miss, asks no model, and opens a match with Enter", () => {
  render(<CommandPalette />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "zzz unmatched question" } });
  expect(screen.getByText("No results")).toBeTruthy();
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state.run).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "? question" } });
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.change(input, { target: { value: "alpha" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(state.run).toHaveBeenCalledTimes(1);
});
