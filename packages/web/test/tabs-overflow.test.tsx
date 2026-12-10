// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Tabs } from "../src/components/ui/Tabs";

const tabs = ["Changes", "History", "Files", "Details", "Sessions"].map((label) => ({
  id: label.toLowerCase(),
  label,
}));

/** A tab strip 200 px wide holding 500 px of tabs (happy-dom has no layout). */
function mockLayout() {
  const widths = { scrollWidth: 500, clientWidth: 200 };
  for (const [name, value] of Object.entries(widths)) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
}

function strip() {
  render(<Tabs label="Inspector" value="changes" onChange={() => {}} tabs={tabs} scrollable />);
  return screen.getByRole("tablist", { name: "Inspector" });
}

beforeEach(mockLayout);
afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

describe("scrolling tab strip", () => {
  it("says which side has more tabs", () => {
    const list = strip();
    expect(list.dataset.overflowStart).toBe("false");
    expect(list.dataset.overflowEnd).toBe("true");
    list.scrollLeft = 300;
    fireEvent.scroll(list);
    expect(list.dataset.overflowStart).toBe("true");
    expect(list.dataset.overflowEnd).toBe("false");
  });

  it("scrolls sideways under a vertical wheel, so a pointer reaches the last tab", () => {
    const list = strip();
    const wheel = new WheelEvent("wheel", { deltaY: 120, cancelable: true, bubbles: true });
    list.dispatchEvent(wheel);
    expect(list.scrollLeft).toBe(120);
    expect(wheel.defaultPrevented).toBe(true);
  });

  it("leaves a sideways gesture alone", () => {
    const list = strip();
    const sideways = new WheelEvent("wheel", { deltaX: 80, deltaY: 10, cancelable: true });
    list.dispatchEvent(sideways);
    expect(sideways.defaultPrevented).toBe(false);
  });

  it("does nothing for a list that does not scroll", () => {
    render(<Tabs label="Plain" value="changes" onChange={() => {}} tabs={tabs} />);
    expect(screen.getByRole("tablist", { name: "Plain" }).dataset.overflowEnd).toBeUndefined();
  });
});
