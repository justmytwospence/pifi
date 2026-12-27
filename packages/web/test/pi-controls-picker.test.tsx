// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContextRing } from "../src/features/code/PiControls";
import { session } from "./fixtures";

vi.mock("../src/app/useBreakpoint", () => ({
  useShortViewport: () => true,
  useBreakpoint: () => "desktop",
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("takes the visible viewport when the keyboard leaves no room above the trigger", () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 393 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  // The trigger (and its wrapper) sit low on a phone on its side.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 500,
    top: 264,
    right: 560,
    bottom: 292,
    width: 60,
    height: 28,
    x: 500,
    y: 264,
    toJSON() {},
  });
  render(
    <ContextRing
      session={session("ses_1", {
        stats: { context: { tokens: 1000, window: 128000, percent: 1 } } as never,
      })}
      enabled
      mobile={false}
    />,
  );
  fireEvent.click(screen.getByTestId("context-ring"));
  const panel = screen.getByRole("dialog", { name: "Context" });
  const vars = () => panel.parentElement!.parentElement!.style;
  expect(panel.className).toContain("right-[calc(var(--safe-right)+0.5rem)]!");
  expect(panel.className).not.toContain("top-(--picker-top)!");
  act(() => {
    viewport.offsetTop = 216;
    viewport.height = 177;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(panel.className).toContain("top-(--picker-top)!");
  expect(vars().getPropertyValue("--picker-top")).toBe("224px");
  expect(vars().getPropertyValue("--picker-height")).toBe("161px");
  act(() => {
    viewport.offsetTop = 0;
    viewport.height = 393;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(panel.className).not.toContain("top-(--picker-top)!");
});
