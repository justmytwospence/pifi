// @vitest-environment happy-dom
import type { Session, SessionMcp } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  mcp: vi.fn(async () => ({ servers: [] })),
  mcpAction: vi.fn(),
  mcpSignIn: vi.fn(),
  mcpSignInStatus: vi.fn(async () => ({})),
  mcpSignInFinish: vi.fn(),
  mcpSignInCancel: vi.fn(async () => ({})),
}));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));

import { CodeContext } from "../src/features/code/context";
import type { SessionContext } from "../src/features/code/hooks";
import { hasMcp, McpChip, McpView, mcpCounts } from "../src/features/code/Mcp";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const mcp: SessionMcp = {
  signIn: true,
  servers: [
    { name: "a", state: "connected", tools: 2, exposure: "codemode", oauth: false },
    { name: "b", state: "not_connected", tools: 0, exposure: "codemode", oauth: true },
    { name: "c", state: "disabled", tools: 0, exposure: "codemode", oauth: false },
  ],
};
const session = (over: Partial<Session> = {}) =>
  ({ id: "s1", runtime: "idle", mcp, readOnly: false, ...over }) as Session;

describe("mcp helpers", () => {
  it("counts connected, enabled and down servers", () => {
    expect(mcpCounts(mcp)).toEqual({ connected: 1, enabled: 2, down: 1 });
  });

  it("shows only for a live session with servers", () => {
    expect(hasMcp(session())).toBe(true);
    expect(hasMcp(session({ runtime: "stopped" }))).toBe(false);
    expect(hasMcp(session({ mcp: null }))).toBe(false);
    expect(hasMcp(session({ mcp: { servers: [], signIn: true } }))).toBe(false);
  });
});

describe("McpChip", () => {
  const ctx = (s: Session) => ({ session: s, link: "connected" }) as unknown as SessionContext;
  it("says how many servers are connected, and warns when one is down", () => {
    render(
      <CodeContext.Provider value={{ mobile: false }}>
        <McpChip ctx={ctx(session())} />
      </CodeContext.Provider>,
    );
    const chip = screen.getByLabelText("MCP: 1 of 2 servers connected");
    expect(chip.className).toContain("text-warning");
    expect(chip.textContent).toContain("1/2");
  });

  it("draws nothing without servers", () => {
    const { container } = render(
      <CodeContext.Provider value={{ mobile: false }}>
        <McpChip ctx={ctx(session({ mcp: null }))} />
      </CodeContext.Provider>,
    );
    expect(container.textContent).toBe("");
  });
});

describe("McpView", () => {
  const down: SessionMcp = {
    signIn: false,
    signInFlow: true,
    servers: [
      {
        name: "inoreader",
        state: "not_connected",
        tools: 0,
        exposure: "codemode",
        oauth: true,
        note: "Needs sign-in",
      },
    ],
  };
  const view = (m: SessionMcp = down) => {
    const ctx = {
      session: session({ mcp: m }),
      link: "connected",
    } as unknown as SessionContext;
    return render(
      <CodeContext.Provider value={{ mobile: true }}>
        <McpView ctx={ctx} />
      </CodeContext.Provider>,
    );
  };
  const flow = (over = {}) => ({
    flowId: "f1",
    server: "inoreader",
    state: "waiting",
    url: "https://auth.example/authorize",
    message: null,
    ...over,
  });

  it("says why a server is down", () => {
    view();
    expect(screen.getByText("Needs sign-in", { selector: "span.basis-full" })).toBeTruthy();
  });

  it("shows Pi's answer to Reconnect on the row", async () => {
    api.mcpAction.mockResolvedValue({
      ok: true,
      result: {
        ok: true,
        outcome: { tone: "error", message: 'MCP server "inoreader" requires sign-in.' },
      },
    });
    view();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("requires sign-in");
    expect(api.mcpAction).toHaveBeenCalledWith("s1", "inoreader", "reconnect");
  });

  it("opens Pi's sign-in page and finishes with the pasted address", async () => {
    api.mcpSignIn.mockResolvedValue(flow());
    api.mcpSignInFinish.mockResolvedValue(flow({ state: "signed_in" }));
    view();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const link = (await screen.findByText("Open the sign-in page")) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://auth.example/authorize");
    expect(api.mcpSignIn).toHaveBeenCalledWith("s1", "inoreader");

    const input = screen.getByLabelText("Address the browser opened");
    fireEvent.change(input, { target: { value: "https://example.com/?code=1" } });
    fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "starts with http://127.0.0.1",
    );
    expect(api.mcpSignInFinish).not.toHaveBeenCalled();

    const good = "http://127.0.0.1:4000/callback?code=abc";
    fireEvent.change(input, { target: { value: good } });
    fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
    await waitFor(() =>
      expect(api.mcpSignInFinish).toHaveBeenCalledWith("s1", "inoreader", "f1", good),
    );
    expect((await screen.findByRole("status")).textContent).toContain("Signed in to inoreader");
  });

  it("keeps the terminal hint for a host without the sign-in flow", () => {
    view({ ...down, signInFlow: undefined });
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.getByText(/\/mcp login inoreader/)).toBeTruthy();
  });
});
