// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RUNTIME_STATUS } from "../src/components/ui/StatusChip";
import { StatusDot, StatusGlyph } from "../src/components/ui/StatusGlyph";

describe("StatusGlyph", () => {
  it("every runtime state has a glyph and a spoken label", () => {
    for (const status of Object.values(RUNTIME_STATUS)) {
      expect(status.glyph).toBeDefined();
      const { getByRole, unmount } = render(<StatusGlyph status={status} />);
      expect(getByRole("img").getAttribute("aria-label")).toBe(status.label);
      unmount();
    }
  });

  it("only running and starting spin", () => {
    for (const [state, status] of Object.entries(RUNTIME_STATUS)) {
      const { container, unmount } = render(<StatusGlyph status={status} />);
      const spins = container.querySelector(".animate-spin") !== null;
      expect([state, spins]).toEqual([state, state === "running" || state === "starting"]);
      unmount();
    }
  });

  it("StatusDot never animates", () => {
    const { container } = render(<StatusDot status={RUNTIME_STATUS.running} />);
    expect(container.innerHTML).not.toMatch(/animate-/);
    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Running");
  });
});
