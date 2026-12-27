// @vitest-environment happy-dom
import type { Panel } from "@pifi/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileDetails } from "../src/features/code/Details";
import type { SessionContext } from "../src/features/code/hooks";
import { useSyncStore } from "../src/sync/store";
import { session } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSyncStore.setState({ panels: {} });
});

describe("a phone's Details", () => {
  it("leaves an extension's session panel to its own view in Tools", () => {
    // Nothing else in Details is under test: its reads stay pending.
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const s = session("s_details");
    const panel = {
      sessionId: s.id,
      adapterId: "slots",
      slot: "@slot/panel",
      title: "Slots details",
      node: { t: "text", text: "x" },
      contribution: { id: "panel", placement: "session.panel" },
      webRenderer: false,
      mobileFallback: "x",
      updatedAt: "2026-01-01T00:00:00Z",
    } as unknown as Panel;
    useSyncStore.setState({ panels: { [s.id]: { [panel.slot]: panel } } as never });
    const ctx: SessionContext = {
      session: s,
      host: undefined,
      hostName: "desk",
      link: "unreachable",
      project: undefined,
      workspace: undefined,
      run: null,
      task: undefined,
      control: "none",
      adapters: [],
    };
    render(
      <MemoryRouter>
        <MobileDetails ctx={ctx} actions={{} as never} github={{ snapshot: null } as never} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Policies")).toBeTruthy();
    expect(screen.queryByText("Slots details")).toBeNull();
  });
});
