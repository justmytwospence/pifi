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
import { hasMcp, McpChip, McpServerList, McpView, mcpCounts } from "../src/features/code/Mcp";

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

describe("inline server recovery", () => {
  it("retries only the selected disconnected server and reports its result", async () => {
    let finish!: (value: unknown) => void;
    api.mcpAction.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const ctx = { session: session(), link: "connected" } as unknown as SessionContext;
    const view = render(<McpServerList ctx={ctx} onlyDisconnected />);
    expect(screen.queryByText("a")).toBeNull();
    expect(screen.getByText("b")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Reconnect" }) as HTMLButtonElement;
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);
    expect(api.mcpAction).toHaveBeenCalledWith("s1", "b", "reconnect");
    expect(button.disabled).toBe(true);
    finish({ result: { outcome: { tone: "error", message: "Needs sign-in" } } });
    expect((await screen.findByRole("alert")).textContent).toContain("Needs sign-in");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    const connected = {
      ...mcp,
      servers: mcp.servers.map((s) => (s.name === "b" ? { ...s, state: "connected" as const } : s)),
    };
    view.rerender(
      <McpServerList ctx={{ ...ctx, session: session({ mcp: connected }) }} onlyDisconnected />,
    );
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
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
    expect(screen.getByText("Needs sign-in", { selector: "span.text-warning" })).toBeTruthy();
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

  it("lists servers by state and opens one to its tools", async () => {
    api.mcp.mockResolvedValueOnce({
      servers: [
        {
          name: "a",
          description: "Server A",
          tools: [
            { name: "alpha_tool", description: "Does alpha" },
            { name: "beta_tool", description: "Does beta" },
          ],
        },
      ],
    });
    view(mcp);
    expect(
      screen.getAllByRole("heading").map((h) => h.textContent?.replace(/\d+$/, "").trim()),
    ).toEqual(["Needs attention", "Connected", "Disabled"]);
    const row = await screen.findByRole("button", { name: /^a/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(screen.getByText("alpha_tool")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "beta" } });
    expect(screen.queryByText("alpha_tool")).toBeNull();
    expect(screen.getByText("beta_tool")).toBeTruthy();
    expect(screen.queryByText("b")).toBeNull();
  });

  it("keeps the terminal hint for a host without the sign-in flow", () => {
    view({ ...down, signInFlow: undefined });
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.getByText(/\/mcp login inoreader/)).toBeTruthy();
  });
});
