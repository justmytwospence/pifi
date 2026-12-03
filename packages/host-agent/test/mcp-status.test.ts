import type { McpState } from "@pifi/pi-runtime";
import { describe, expect, it } from "vitest";
import { mcpPanel, mcpTabPanel } from "../src/mcp-status.js";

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
const rowsOf = (p: ReturnType<typeof mcpPanel>) => (p.node as any).children[0].rows as any[];

describe("mcpPanel", () => {
  it("is hidden without built-in MCP servers", () => {
    expect(mcpPanel(null, "rpc").node).toBeNull();
    expect(
      mcpPanel({ builtin: false, starting: false, servers: [server({})] }, "rpc").node,
    ).toBeNull();
    expect(mcpPanel({ builtin: true, starting: false, servers: [] }, "rpc").node).toBeNull();
  });

  it("counts, orders and offers Reconnect, and Sign in only in RPC sessions", () => {
    const state: McpState = {
      builtin: true,
      starting: false,
      servers: [
        server({ name: "a", tools: 3 }),
        server({ name: "b", kind: "http", oauth: true }),
        server({ name: "c", enabled: false }),
      ],
    };
    const rpc = mcpPanel(state, "rpc");
    expect(rpc.contribution?.tracker).toMatchObject({
      count: "1/2",
      status: "attention",
      step: "1 need attention",
    });
    expect(rowsOf(rpc).map((r) => [r.title, r.status])).toEqual([
      ["b", "not connected"],
      ["a", "connected"],
      ["c", "disabled"],
    ]);
    expect(rowsOf(rpc)[0].actions.map((a: any) => a.id)).toEqual([
      "mcp.reconnect:b",
      "mcp.login:b",
    ]);
    expect(rowsOf(rpc)[1].meta).toBe("3 tools · codemode");

    const terminal = mcpPanel(state, "terminal");
    expect(rowsOf(terminal)[0].actions.map((a: any) => a.id)).toEqual(["mcp.reconnect:b"]);
    expect(JSON.stringify(terminal.node)).toContain("Sign in from the terminal: /mcp login b");
  });

  it("is connecting while starting, and ok when everything is connected", () => {
    const starting = mcpPanel({ builtin: true, starting: true, servers: [server({})] }, "rpc");
    expect(rowsOf(starting)[0].status).toBe("connecting…");
    expect(starting.contribution?.tracker?.status).toBeUndefined();
    const ok = mcpPanel({ builtin: true, starting: false, servers: [server({ tools: 1 })] }, "rpc");
    expect(ok.contribution?.tracker).toMatchObject({ count: "1/1", status: "ok" });
  });

  it("lists each server's tools in a folded section, and mirrors the chip as a tab", () => {
    const state: McpState = {
      builtin: true,
      starting: false,
      servers: [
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
    const chip = mcpPanel(state, "rpc");
    const section = (chip.node as any).children.find((c: any) => c.t === "section");
    expect(section).toMatchObject({
      title: "docs · 2 tools",
      collapsible: true,
      open: false,
      children: [
        { t: "text", text: "Product docs" },
        {
          t: "table",
          rows: [
            ["search", "Search the docs"],
            ["read", "Read a page"],
          ],
        },
      ],
    });
    expect(mcpTabPanel(chip)).toMatchObject({
      title: "MCP",
      node: chip.node,
      contribution: { placement: "session.panel" },
    });
    expect(mcpTabPanel(mcpPanel(null, "rpc")).node).toBeNull();
  });
});
