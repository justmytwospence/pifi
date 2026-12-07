// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/features/desk/api", () => ({
  getOverseer: () => new Promise(() => {}),
  updateOverseerSettings: vi.fn(),
}));

const { DeskSection } = await import("../src/features/settings/DeskSection");
const { DeskSide, DeskHeader } = await import("../src/features/desk");
const { DeskAnswer } = await import("../src/features/desk/DeskAnswer");
const { AskPanel } = await import("../src/features/desk/AskCorner");

const state = {
  settings: {
    enabled: true,
    hostId: null,
    profileId: null,
    instructions: "",
    digestTime: "07:00",
    timezone: "UTC",
    needsInputMinutes: 30,
    wakeOn: { failed: true, review: true, needsInput: true },
  },
  revision: 1,
  sessionId: "desk",
  chapters: [],
  hostOnline: false,
  costTodayUsd: null,
  wakesToday: 0,
  unavailableReason: null,
};

describe("Desk pages mount without re-rendering forever", () => {
  it.each([
    ["Settings › Desk", () => <DeskSection />],
    ["the Desk's side pane", () => <DeskSide state={state} sessionId="desk" />],
    [
      "the Ask PiFi header",
      () => (
        <DeskHeader
          session={undefined}
          unavailable={null}
          mobile={false}
          starting={false}
          onRestart={() => {}}
          onDetails={() => {}}
        />
      ),
    ],
    ["the corner panel", () => <AskPanel sessionId="desk" pathname="/board" onClose={() => {}} />],
    [
      "the palette answer",
      () => <DeskAnswer ask={{ sessionId: "desk", question: "why?", context: null, since: -1 }} />,
    ],
  ])("%s", async (_name, view) => {
    const el = document.createElement("div");
    const root = createRoot(el);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => root.render(<MemoryRouter>{view()}</MemoryRouter>));
    expect(errors.mock.calls.flat().join("\n")).not.toMatch(/getSnapshot|Maximum update depth/);
    expect(el.textContent).not.toBe("");
    act(() => root.unmount());
    errors.mockRestore();
  });
});
