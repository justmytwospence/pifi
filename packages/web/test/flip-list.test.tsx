// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFlipList } from "../src/lib/useFlipList";

const ROW = 40;

function List({ ids }: { ids: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useFlipList(ref);
  return (
    <div ref={ref} data-testid="root">
      {ids.map((id) => (
        <div key={id} data-flip-id={id} />
      ))}
    </div>
  );
}

let animate: ReturnType<typeof vi.fn>;
let reduced = false;

beforeEach(() => {
  reduced = false;
  animate = vi.fn(() => ({ id: "", cancel() {} }));
  // Lay rows out top to bottom by DOM order; the container is 400px tall at the origin.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === "root") return new DOMRect(0, 0, 200, 400);
    const i = Array.prototype.indexOf.call(this.parentElement!.children, this);
    return new DOMRect(0, i * ROW, 200, ROW);
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 400,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => ROW,
  });
  HTMLElement.prototype.animate = animate as never;
  HTMLElement.prototype.getAnimations = () => [];
  window.matchMedia = ((q: string) => ({ matches: reduced && q.includes("reduce") })) as never;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const moves = () =>
  animate.mock.calls.map(([frames]) => (frames as Keyframe[])[0]!.transform ?? "fade");

describe("useFlipList", () => {
  it("does nothing on the first render", () => {
    render(<List ids={["a", "b", "c"]} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it("slides moved rows from their old place and fades in new ones", () => {
    const { rerender } = render(<List ids={["a", "b", "c"]} />);
    rerender(<List ids={["c", "a", "b", "d"]} />);
    // c moved up two rows (starts 80px lower), a and b down one (start 40px higher), d is new.
    expect(moves()).toEqual([
      "translate(0px, 80px)",
      "translate(0px, -40px)",
      "translate(0px, -40px)",
      "fade",
    ]);
  });

  it("leaves rows that stayed put alone", () => {
    const { rerender } = render(<List ids={["a", "b"]} />);
    rerender(<List ids={["a", "b"]} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it("respects reduced motion", () => {
    const { rerender } = render(<List ids={["a", "b"]} />);
    reduced = true;
    rerender(<List ids={["b", "a"]} />);
    expect(animate).not.toHaveBeenCalled();
  });
});
