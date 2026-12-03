// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useVimTextarea } from "../src/lib/useVimTextarea";

afterEach(cleanup);

function Harness({ enabled, initial = "hello" }: { enabled: boolean; initial?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(initial);
  const vim = useVimTextarea({ enabled, ref, value, onChange: setValue });
  return (
    <>
      <textarea
        ref={ref}
        data-testid="ta"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={vim.onFocus}
        onKeyDown={(e) => {
          vim.handleKeyDown(e);
        }}
      />
      <span data-testid="mode">{vim.mode ?? "off"}</span>
    </>
  );
}

const setup = (enabled: boolean, caret = 2) => {
  const r = render(<Harness enabled={enabled} />);
  const ta = r.getByTestId("ta") as HTMLTextAreaElement;
  ta.focus();
  ta.setSelectionRange(caret, caret);
  return { ta, mode: () => r.getByTestId("mode").textContent };
};

// fireEvent returns false when the event was default-prevented.
const press = (ta: HTMLElement, key: string, init: object = {}) =>
  !fireEvent.keyDown(ta, { key, ...init });

describe("useVimTextarea", () => {
  it("does nothing when disabled", () => {
    const { ta, mode } = setup(false);
    expect(mode()).toBe("off");
    expect(press(ta, "Escape")).toBe(false);
    expect(press(ta, "x")).toBe(false);
  });
  it("starts in Insert, Escape goes to Normal", () => {
    const { ta, mode } = setup(true);
    expect(mode()).toBe("insert");
    expect(press(ta, "a")).toBe(false);
    expect(press(ta, "Escape")).toBe(true);
    expect(mode()).toBe("normal");
  });
  it("x deletes under the block cursor", () => {
    const { ta } = setup(true, 2);
    press(ta, "Escape");
    expect(ta.selectionStart).toBe(1);
    expect(press(ta, "x")).toBe(true);
    expect(ta.value).toBe("hllo");
  });
  it("Escape in Normal is left to the page", () => {
    const { ta } = setup(true);
    press(ta, "Escape");
    expect(press(ta, "Escape")).toBe(false);
  });
  it("does not consume Enter or Meta combos", () => {
    const { ta } = setup(true);
    press(ta, "Escape");
    expect(press(ta, "Enter")).toBe(false);
    expect(press(ta, "a", { metaKey: true })).toBe(false);
  });
  it("focusing again returns to Insert", () => {
    const { ta, mode } = setup(true);
    press(ta, "Escape");
    expect(mode()).toBe("normal");
    fireEvent.focus(ta);
    expect(mode()).toBe("insert");
  });
});
