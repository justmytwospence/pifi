// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerKeyboardLayer } from "../src/components/ui/keyboardLayers";
import { useFocusTrap } from "../src/components/ui/useFocusTrap";
import { usePaletteFocus } from "../src/features/palette/usePaletteFocus";

const coarse = vi.hoisted(() => ({ value: false }));
vi.mock("../src/app/useBreakpoint", () => ({
  useBreakpoint: () => "desktop",
  useCoarsePointer: () => coarse.value,
}));

function Harness({ open, close }: { open: boolean; close: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useFocusTrap(root, open, close, input);
  const { onInputBlur } = usePaletteFocus(open, root, input, close);
  return (
    <>
      <div ref={root}>
        <input aria-label="Search" ref={input} onBlur={onInputBlur} />
        <button type="button">Inside</button>
      </div>
      <button type="button">Outside</button>
    </>
  );
}

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

beforeEach(() => {
  coarse.value = false;
});
afterEach(cleanup);

describe("palette focus", () => {
  it("closes on one Escape wherever focus is", () => {
    const close = vi.fn();
    render(<Harness open close={close} />);
    screen.getByText("Outside").focus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leaves Escape to a layer above it", () => {
    const close = vi.fn();
    const other = vi.fn();
    render(<Harness open close={close} />);
    const unregister = registerKeyboardLayer({
      root: { current: document.body },
      onEscape: other,
      trapsFocus: true,
    });
    fireEvent.keyDown(document.body, { key: "Escape" });
    unregister();
    expect(other).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("sends typing to the search but not shortcuts", () => {
    render(<Harness open close={() => {}} />);
    const outside = screen.getByText("Outside");
    outside.focus();
    fireEvent.keyDown(outside, { key: "a", ctrlKey: true });
    expect(document.activeElement).toBe(outside);
    fireEvent.keyDown(outside, { key: "a" });
    expect(document.activeElement).toBe(screen.getByLabelText("Search"));
  });

  it("takes focus back when the search is blurred", async () => {
    render(<Harness open close={() => {}} />);
    const search = screen.getByLabelText("Search");
    await frame();
    search.focus();
    screen.getByText("Outside").focus();
    await frame();
    expect(document.activeElement).toBe(search);
    screen.getByText("Inside").focus();
    await frame();
    expect(document.activeElement).toBe(screen.getByText("Inside"));
  });

  it("closes when something drops the search to nowhere", async () => {
    const close = vi.fn();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<Harness open close={close} />);
    const search = screen.getByLabelText("Search");
    await frame();
    search.focus();
    search.blur();
    await frame();
    hasFocus.mockRestore();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not take focus back on a phone", async () => {
    coarse.value = true;
    render(<Harness open close={() => {}} />);
    const search = screen.getByLabelText("Search");
    await frame();
    search.focus();
    screen.getByText("Outside").focus();
    await frame();
    expect(document.activeElement).toBe(screen.getByText("Outside"));
  });

  it("stops listening once closed", () => {
    const close = vi.fn();
    const { rerender } = render(<Harness open close={close} />);
    rerender(<Harness open={false} close={close} />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });
});
