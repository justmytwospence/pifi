// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceBoundary } from "../src/features/code/WorkspaceBoundary";

afterEach(cleanup);

function Boom({ fail }: { fail: { now: boolean } }): never | null {
  if (fail.now) throw new Error("secret transcript text");
  return null;
}

describe("WorkspaceBoundary", () => {
  it("contains a crashed view, retries, closes, and logs no content", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = { now: true };
    const onClose = vi.fn();
    render(
      <div>
        <p>conversation</p>
        <WorkspaceBoundary identity="s:inspector:pr" onClose={onClose}>
          <Boom fail={fail} />
        </WorkspaceBoundary>
      </div>,
    );
    expect(screen.getByText("Couldn’t open this view")).toBeTruthy();
    expect(screen.getByText("conversation")).toBeTruthy();
    // React reports a caught error itself; the boundary's own line carries no content.
    const own = log.mock.calls.filter((c) => c[0] === "View crashed");
    expect(own).toEqual([["View crashed"]]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
    fail.now = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText("Couldn’t open this view")).toBeNull();
    log.mockRestore();
  });
});
