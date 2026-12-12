// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Popover } from "../src/components/ui/Popover";

vi.mock("../src/app/useBreakpoint", () => ({ useShortViewport: () => false }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("fits the visual viewport and updates when it pans or resizes", () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 30, height: 180 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 20,
    top: 100,
    right: 80,
    bottom: 120,
    width: 60,
    height: 20,
    x: 20,
    y: 100,
    toJSON() {},
  });
  render(
    <Popover
      open
      onOpenChange={() => {}}
      fitViewport
      label="Picker"
      trigger={(props) => <button {...props}>Open</button>}
    >
      Content
    </Popover>,
  );
  const panel = screen.getByRole("dialog", { name: "Picker" });
  expect(panel.style.top).toBe("124px");
  expect(panel.style.maxHeight).toBe("78px");
  act(() => {
    viewport.offsetTop = 60;
    viewport.height = 80;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(panel.style.maxHeight).toBe("8px");
  act(() => {
    viewport.height = 10;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(parseFloat(panel.style.maxHeight)).toBe(0);
});
