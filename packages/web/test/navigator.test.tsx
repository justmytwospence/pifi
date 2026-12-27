// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Navigator } from "../src/features/code/Navigator";
import { useSyncStore } from "../src/sync/store";
import { attention, interaction, session } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Navigator", () => {
  it("leads a waiting row with its question, links the request and offers Activity", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 })),
    );
    useSyncStore.setState({
      hydrated: true,
      sessions: {
        ses_1: session("ses_1", { runtime: "waiting_input" }),
        ses_2: session("ses_2", { runtime: "running", title: "Busy one" }),
      },
      interactions: {
        int_1: interaction("int_1", { sessionId: "ses_1", title: "Allow this change?" }),
      },
      attention: { a: attention("a", { sessionId: null, reason: "host_unreachable" }) },
    });
    render(
      <MemoryRouter>
        <Navigator
          variant="pane"
          selectedId={null}
          onNewSession={() => {}}
          onBrowseRepository={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Needs you",
      "Working",
    ]);
    const [first] = screen.getAllByTestId("session-row");
    expect(first!.textContent).toContain("Allow this change?");
    expect(first!.getAttribute("href")).toBe("/code/ses_1?interaction=int_1");
    expect(screen.getByTestId("activity-row").getAttribute("href")).toBe("/attention");
    const filter = screen.getByTestId("host-filter");
    expect(filter.textContent).toContain("All hosts");
    // Both the menu and its button stop at the list's width, so a long name is cut, not spilled.
    expect(filter.classList).toContain("max-w-full");
    expect(filter.parentElement!.classList).toContain("max-w-full");
  });
});
