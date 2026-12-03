import type { McpState } from "@pifi/pi-runtime";
import { describe, expect, it } from "vitest";
import {
  mcpDetail,
  mcpSummary,
  parseMcpAttention,
  reconnectNote,
  retiredMcpPanels,
} from "../src/mcp-status.js";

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
    expect(mcpSummary(null, { transport: "rpc" })).toBeNull();
    expect(
      mcpSummary({ builtin: false, starting: false, servers: [server({})] }, { transport: "rpc" }),
    ).toBeNull();
    expect(
      mcpSummary({ builtin: true, starting: false, servers: [] }, { transport: "rpc" }),
    ).toBeNull();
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
    expect(mcpSummary(state, { transport: "rpc" })).toEqual({
      signIn: true,
      servers: [
        { name: "b", state: "not_connected", tools: 0, exposure: "codemode", oauth: true },
        { name: "a", state: "connected", tools: 3, exposure: "codemode", oauth: false },
        { name: "c", state: "disabled", tools: 0, exposure: "codemode", oauth: false },
      ],
    });
    expect(mcpSummary(state, { transport: "terminal" })?.signIn).toBe(false);
  });

  it("is connecting while starting", () => {
    const s = mcpSummary(
      { builtin: true, starting: true, servers: [server({})] },
      { transport: "rpc" },
    );
    expect(s?.servers[0]?.state).toBe("connecting");
  });
});

describe("MCP notes", () => {
  const state: McpState = {
    builtin: true,
    starting: false,
    servers: [
      server({ name: "inoreader", kind: "http", oauth: true }),
      server({ name: "docs", tools: 2 }),
    ],
  };

  it("puts Pi's reason on a down server only, and flags the sign-in flow", () => {
    const notes = new Map([
      ["inoreader", "Needs sign-in"],
      ["docs", "Failed: stale"],
    ]);
    const summary = mcpSummary(state, { transport: "terminal", notes, signInFlow: true });
    expect(summary?.signInFlow).toBe(true);
    expect(summary?.signIn).toBe(false);
    expect(summary?.servers.find((s) => s.name === "inoreader")?.note).toBe("Needs sign-in");
    expect(summary?.servers.find((s) => s.name === "docs")).not.toHaveProperty("note");
    expect(mcpSummary(state, { transport: "rpc" })).not.toHaveProperty("signInFlow");
  });

  it("reads Pi's startup warning", () => {
    const msg =
      "MCP servers need attention:\n  boglefolio: needs sign-in\n  obsidian: failed: MCP HTTP request failed with status 405: Method Not Allowed\nRun /mcp to fix.";
    expect(parseMcpAttention(msg)).toEqual(
      new Map([
        ["boglefolio", "Needs sign-in"],
        ["obsidian", "Failed: MCP HTTP request failed with status 405: Method Not Allowed"],
      ]),
    );
    expect(parseMcpAttention("Something else")).toBeNull();
  });

  it("turns a reconnect answer into a note", () => {
    expect(reconnectNote('MCP server "inoreader" requires sign-in. Run /mcp to sign in.')).toBe(
      "Needs sign-in",
    );
    expect(reconnectNote("connection refused")).toBe("Connection refused");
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
