// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isPhoneOnItsSide } from "../src/app/useBreakpoint";
import { useComposingWithKeyboard, useTypingInComposer } from "../src/app/useComposing";

describe("isPhoneOnItsSide", () => {
  const phone = { screenWidth: 393, screenHeight: 852 };

  it("is a touch phone turned to landscape", () => {
    expect(isPhoneOnItsSide({ coarse: true, landscape: true, ...phone })).toBe(true);
    // Android reports the screen in its current orientation.
    expect(
      isPhoneOnItsSide({ coarse: true, landscape: true, screenWidth: 915, screenHeight: 412 }),
    ).toBe(true);
  });

  it("is not a phone held upright, even when the keyboard or a split screen makes it wide", () => {
    // The viewport of a 360x640 phone with the keyboard up is about 360x280; the screen is portrait.
    expect(
      isPhoneOnItsSide({ coarse: true, landscape: false, screenWidth: 360, screenHeight: 640 }),
    ).toBe(false);
  });

  it("is not a tablet on its side whose keyboard shrinks the viewport", () => {
    // resizes-content brings a 1280x800 tablet's viewport to about 400 high; the screen stays.
    expect(
      isPhoneOnItsSide({ coarse: true, landscape: true, screenWidth: 1280, screenHeight: 800 }),
    ).toBe(false);
  });

  it("is not a short desktop window", () => {
    expect(
      isPhoneOnItsSide({ coarse: false, landscape: true, screenWidth: 1440, screenHeight: 900 }),
    ).toBe(false);
    expect(isPhoneOnItsSide({ coarse: false, landscape: true, ...phone })).toBe(false);
  });
});

const seen: Record<string, boolean> = {};
const later: { value?: boolean } = {};

function Child() {
  seen.child = useComposingWithKeyboard();
  seen.composer = useTypingInComposer();
  return (
    <>
      <textarea data-testid="composer" data-keyboard-composer="ses_1" />
      <input data-testid="search" type="search" />
    </>
  );
}

function Parent() {
  seen.parent = useComposingWithKeyboard();
  seen.parentComposer = useTypingInComposer();
  return <Child />;
}

function Later() {
  later.value = useComposingWithKeyboard();
  return null;
}

describe("keyboard store", () => {
  let height = 400;
  const vv = new EventTarget() as EventTarget & { height: number };

  beforeEach(() => {
    height = 400;
    Object.defineProperty(vv, "height", { configurable: true, get: () => height });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 400 });
  });
  afterEach(cleanup);

  async function keyboard(open: boolean) {
    await act(async () => {
      height = open ? 150 : 400;
      vv.dispatchEvent(new Event("resize"));
    });
  }

  async function blur(el: HTMLElement) {
    await act(async () => {
      el.blur();
      await new Promise((r) => setTimeout(r, 5));
    });
  }

  it("tells every subscriber, not only the first", async () => {
    const view = render(<Parent />);
    // Passive effects run child first, so the child subscribes before its parent.
    await act(async () => view.getByTestId("composer").focus());
    await keyboard(true);
    expect(seen).toMatchObject({ parent: true, child: true, composer: true, parentComposer: true });
    await blur(view.getByTestId("composer"));
    await keyboard(false);
    expect(seen).toMatchObject({ parent: false, child: false, composer: false });
  });

  it("tells a component that subscribes later as well", async () => {
    const first = render(<Child />);
    await act(async () => first.getByTestId("composer").focus());
    render(<Later />);
    await keyboard(true);
    expect(later.value).toBe(true);
    await blur(first.getByTestId("composer"));
    await keyboard(false);
    expect(later.value).toBe(false);
  });

  it("does not count a search beside the composer as typing in it", async () => {
    const view = render(<Parent />);
    await act(async () => view.getByTestId("search").focus());
    await keyboard(true);
    expect(seen.child).toBe(true);
    expect(seen.composer).toBe(false);
  });
});
