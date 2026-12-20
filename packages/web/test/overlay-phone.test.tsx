// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog, Dialog } from "../src/components/ui/Overlay";

const bp = vi.hoisted(() => ({ value: "mobile" }));
vi.mock("../src/app/useBreakpoint", () => ({
  useBreakpoint: () => bp.value,
  useCoarsePointer: () => false,
  useShortViewport: () => false,
}));

beforeEach(() => {
  bp.value = "mobile";
});
afterEach(cleanup);

describe("overlays on a phone", () => {
  it("a dialog is a bottom sheet with a grabber", () => {
    render(
      <Dialog open onClose={() => undefined} title="Rename session">
        body
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Rename session" });
    expect(dialog.className).toContain("pifi-sheet");
    expect(dialog.querySelector(".pifi-grab")).toBeTruthy();
  });

  it("a confirmation stays a centered alert", () => {
    render(
      <ConfirmDialog
        open
        onClose={() => undefined}
        title="Archive this session?"
        confirmLabel="Archive"
        onConfirm={() => undefined}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Archive this session?" });
    expect(dialog.className).not.toContain("pifi-sheet");
    expect(dialog.querySelector(".pifi-grab")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("a dialog stays centered on desktop", () => {
    bp.value = "desktop";
    render(
      <Dialog open onClose={() => undefined} title="Rename session">
        body
      </Dialog>,
    );
    expect(screen.getByRole("dialog").className).toContain("max-w-lg");
  });
});
