// @vitest-environment happy-dom
import type { Session, SessionMcp } from "@pifi/protocol";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/features/code/api", () => ({
  codeApi: { mcp: vi.fn(async () => ({ servers: [] })), mcpAction: vi.fn() },
}));

import { CodeContext } from "../src/features/code/context";
import type { SessionContext } from "../src/features/code/hooks";
import { hasMcp, McpChip, mcpCounts } from "../src/features/code/Mcp";

afterEach(cleanup);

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
