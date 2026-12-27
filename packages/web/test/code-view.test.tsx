// @vitest-environment happy-dom
import type { Project } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const viewing = vi.hoisted(() => vi.fn());
vi.mock("../src/presence", () => ({ useViewingSession: viewing }));
vi.mock("../src/features/code/Navigator", () => ({ Navigator: () => <nav>Sessions</nav> }));
vi.mock("../src/features/code/SessionView", () => ({
  SessionWorkspace: ({ focusInteractionId }: { focusInteractionId: string | null }) => (
    <p data-testid="open">{focusInteractionId}</p>
  ),
}));
vi.mock("../src/features/code/SessionActions", () => ({ useSessionActions: () => ({}) }));
const flow = vi.hoisted(() => vi.fn());
vi.mock("../src/features/code/NewSession", () => ({
  NewSessionFlow: (props: Record<string, unknown>) => {
    flow(props);
    return <p>New session form</p>;
  },
}));

import CodeView from "../src/features/code";
import { usePrefs } from "../src/prefs";
import { syncStore } from "../src/sync/store";
import { session } from "./fixtures";

let at: ReturnType<typeof useLocation>;
function Page() {
  at = useLocation();
  return <CodeView />;
}
const show = (path: string, state?: unknown) => {
  const [pathname, search] = path.split("?");
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          { path: "/code", element: <Page /> },
          { path: "/code/:sessionId", element: <Page /> },
        ],
        { initialEntries: [{ pathname, search: search ? `?${search}` : "", state }] },
      )}
    />,
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  usePrefs.setState({ lastSessionId: "ses_1" });
  syncStore.setState({
    hydrated: true,
    sessions: { ses_1: session("ses_1") },
    projects: { prj_1: { id: "prj_1", name: "pifi" } as Project },
  });
});
afterEach(cleanup);

describe("Sessions with nothing picked", () => {
  it("does not reopen the last session, and so does not mark it read", () => {
    show("/code");
    expect(at.pathname).toBe("/code");
    expect(screen.getByText("Select a session")).toBeTruthy();
    expect(screen.queryByTestId("open")).toBeNull();
    expect(viewing.mock.calls.every(([id]) => id === null)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(screen.getByText("New session form")).toBeTruthy();
  });

  it("offers the start screen where there is no session yet", () => {
    syncStore.setState({ sessions: {} });
    show("/code");
    expect(flow).toHaveBeenLastCalledWith(expect.objectContaining({ quiet: true, pane: true }));
  });
});

describe("a launch link", () => {
  it("opens the form at its exact location and takes the request off the address", () => {
    show("/code?launch=new&projectId=prj_1&hostId=hst_1&checkoutId=chk_1&workspaceId=wsp_1");
    expect(flow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        projectId: "prj_1",
        hostId: "hst_1",
        checkoutId: "chk_1",
        workspaceId: "wsp_1",
      }),
    );
    expect(at.search).toBe("");
  });
});

describe("an open session", () => {
  it("passes the exact request on and counts as seen", () => {
    show("/code/ses_1?interaction=int_9");
    expect(screen.getByTestId("open").textContent).toBe("int_9");
    expect(viewing).toHaveBeenLastCalledWith("ses_1");
  });
});
