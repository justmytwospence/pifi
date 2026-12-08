// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { chooseFitDensity, measureOverflow, mergeOverflow } from "../src/app/fitDensity";

const o = (compact: number, standard: number, comfortable: number) => ({
  compact,
  standard,
  comfortable,
});

describe("chooseFitDensity", () => {
  it("upgrades only with the margin to spare", () => {
    expect(chooseFitDensity("compact", "compact", o(-300, -120, -10))).toBe("standard");
  });
  it("never goes below the setting", () => {
    expect(chooseFitDensity("standard", "standard", o(50, 60, 90))).toBe("standard");
  });
  it("stays while it still fits", () => {
    expect(chooseFitDensity("compact", "comfortable", o(-300, -50, -5))).toBe("comfortable");
  });
  it("drops once it overflows", () => {
    expect(chooseFitDensity("compact", "comfortable", o(-300, -40, 10))).toBe("standard");
  });
  it("needs every step in between to fit", () => {
    expect(chooseFitDensity("compact", "compact", o(-300, 5, -100))).toBe("compact");
  });
  it("follows the setting without measurements", () => {
    expect(chooseFitDensity("standard", "comfortable", null)).toBe("standard");
  });
});

describe("mergeOverflow", () => {
  it("takes the worst per density, and null is identity", () => {
    expect(mergeOverflow(o(1, 5, 9), o(3, 2, 10))).toEqual(o(3, 5, 10));
    expect(mergeOverflow(null, o(1, 2, 3))).toEqual(o(1, 2, 3));
    expect(mergeOverflow(o(1, 2, 3), null)).toEqual(o(1, 2, 3));
  });
});

function rect(el: HTMLElement, top: number, height: number) {
  el.getBoundingClientRect = () => ({ top, height, bottom: top + height }) as DOMRect;
}

function build(reserve?: string) {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "clientHeight", { value: 500 });
  Object.defineProperty(scroller, "scrollTop", { value: 0, writable: true });
  rect(scroller, 0, 500);
  const reveal = (at: string, natural: number) => {
    const w = document.createElement("div");
    w.dataset.reveal = at;
    const inner = document.createElement("div");
    Object.defineProperty(inner, "scrollHeight", { value: natural });
    w.append(inner);
    rect(w, 0, 0);
    scroller.append(w);
  };
  reveal("standard comfortable", 40);
  reveal("comfortable", 30);
  const end = document.createElement("div");
  end.dataset.fitEnd = reserve ?? "";
  rect(end, 300, 0);
  scroller.append(end);
  return scroller;
}

describe("measureOverflow", () => {
  it("predicts each density from the collapsed content", () => {
    expect(measureOverflow(build())).toEqual(o(-200, -160, -130));
  });
  it("counts trailing padding after the sentinel", () => {
    expect(measureOverflow(build("12"))).toEqual(o(-188, -148, -118));
  });
  it("is null without a sentinel", () => {
    expect(measureOverflow(document.createElement("div"))).toBeNull();
  });
});
