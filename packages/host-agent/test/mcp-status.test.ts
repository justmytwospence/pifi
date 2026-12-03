import type { McpState } from "@pifi/pi-runtime";
import { describe, expect, it } from "vitest";
import { mcpDetail, mcpSummary, retiredMcpPanels } from "../src/mcp-status.js";

const server = (over: Partial<McpState["servers"][number]>): McpState["servers"][number] => ({
  name: "a",
  kind: "stdio",
  enabled: true,
  exposure: "codemode",
  tools: 0,
  oauth: false,
  source: "user",
  toolList: [],
  ...over,
});

describe("mcpSummary", () => {
  it("is null without built-in MCP servers", () => {
    expect(mcpSummary(null, "rpc")).toBeNull();
    expect(
      mcpSummary({ builtin: false, starting: false, servers: [server({})] }, "rpc"),
    ).toBeNull();
    expect(mcpSummary({ builtin: true, starting: false, servers: [] }, "rpc")).toBeNull();
  });

  it("orders servers by state, and signs in only in RPC sessions", () => {
    const state: McpState = {
      builtin: true,
      starting: false,
      servers: [
        server({ name: "a", tools: 3 }),
        server({ name: "b", kind: "http", oauth: true }),
        server({ name: "c", enabled: false }),
      ],
    };
    expect(mcpSummary(state, "rpc")).toEqual({
      signIn: true,
      servers: [
        { name: "b", state: "not_connected", tools: 0, exposure: "codemode", oauth: true },
        { name: "a", state: "connected", tools: 3, exposure: "codemode", oauth: false },
        { name: "c", state: "disabled", tools: 0, exposure: "codemode", oauth: false },
      ],
    });
    expect(mcpSummary(state, "terminal")?.signIn).toBe(false);
  });

  it("is connecting while starting", () => {
    const s = mcpSummary({ builtin: true, starting: true, servers: [server({})] }, "rpc");
    expect(s?.servers[0]?.state).toBe("connecting");
  });
});

describe("mcpDetail", () => {
  it("lists each server's tools in the summary's order", () => {
    const state: McpState = {
      builtin: true,
      starting: false,
      servers: [
        server({ name: "z", tools: 0 }),
        server({
          name: "docs",
          tools: 2,
          description: "Product docs",
          toolList: [
            { name: "search", description: "Search the docs" },
            { name: "read", description: "Read a page" },
          ],
        }),
      ],
    };
    expect(mcpDetail(state)).toEqual({
      servers: [
        { name: "z", description: null, tools: [] },
        {
          name: "docs",
          description: "Product docs",
          tools: [
            { name: "search", description: "Search the docs" },
            { name: "read", description: "Read a page" },
          ],
        },
      ],
    });
  });

  it("is empty without built-in MCP", () => {
    expect(mcpDetail(null)).toEqual({ servers: [] });
    expect(mcpDetail({ builtin: false, starting: false, servers: [server({})] })).toEqual({
      servers: [],
    });
  });
});

describe("retiredMcpPanels", () => {
  it("withdraws the old chip and tab", () => {
    const panels = retiredMcpPanels();
    expect(panels.map((p) => p.slot)).toEqual(["@slot/mcp", "@slot/mcp-tab"]);
    expect(panels.every((p) => p.node === null)).toBe(true);
  });
});
