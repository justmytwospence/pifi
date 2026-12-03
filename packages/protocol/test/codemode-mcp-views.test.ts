import { describe, expect, it } from "vitest";
import {
  builtinToolView,
  codemodeToolView,
  describeTool,
  toolOutputForDisplay,
} from "../src/index.js";

describe("describeTool for codemode, MCP and tool search", () => {
  it("reads a codemode script by its first line of code", () => {
    const v = describeTool(
      { name: "codemode", args: { code: "// @options: {}\nconst a = 1;\nreturn a;" } },
      null,
    );
    expect(v).toMatchObject({
      verb: "Ran script",
      activeVerb: "Running script",
      target: "const a = 1;",
      meta: ["+1 line"],
      detail: { t: "script" },
    });
  });

  it("names an MCP tool by its server and tool, and reads tool search and resources", () => {
    expect(
      describeTool({ name: "mcp__obsidian__search_notes", args: { query: "x" } }, null),
    ).toMatchObject({ verb: "obsidian search notes", target: "x" });
    expect(describeTool({ name: "tool_search", args: { query: "slack" } }, null)).toMatchObject({
      verb: "Searched tools",
      target: "slack",
    });
    expect(
      describeTool({ name: "read_mcp_resource", args: { server: "s", uri: "u" } }, null),
    ).toMatchObject({ verb: "Read MCP resource", target: "u", meta: ["s"] });
    expect(describeTool({ name: "list_mcp_resources", args: {} }, null)).toMatchObject({
      verb: "Listed MCP resources",
      target: "all servers",
    });
  });
});

describe("codemodeToolView", () => {
  const calls = [
    { id: "a", name: "bash", args: "ls", status: "ok", durationMs: 12, cost: 0.0042 },
    { id: "b", name: "mcp__obsidian__search", args: "q", status: "error", error: "boom\nbad" },
    { id: "c", name: "read", args: "", status: "running" },
  ];

  it("lists the calls with status, time and cost", () => {
    const view = codemodeToolView({ args: { code: "a();\nb();" }, details: { calls } });
    expect(view?.meta).toEqual(["+1 line", "3 calls", "$0.0042"]);
    const section = view?.detail as { children: any[] };
    expect(section.children[0].rows.map((r: any) => [r.title, r.status, r.meta])).toEqual([
      ["bash ls", "done", "12ms · $0.0042"],
      ["obsidian · search q", "failed", undefined],
      ["read", "running", undefined],
    ]);
    expect(section.children[1]).toMatchObject({
      tone: "danger",
      text: "obsidian · search: boom bad",
    });
  });

  it("is absent without calls and cuts a long list", () => {
    expect(codemodeToolView({ args: {}, details: {} })).toBeUndefined();
    const many = Array.from({ length: 45 }, (_, i) => ({ name: `t${i}`, status: "ok" }));
    const view = codemodeToolView({ args: {}, details: { calls: many } });
    const children = (view?.detail as unknown as { children: any[] } | undefined)?.children ?? [];
    expect(children[0]).toMatchObject({ text: "5 earlier calls" });
    expect(children[1].rows).toHaveLength(40);
  });

  it("is what builtinToolView gives a finished codemode call", () => {
    expect(
      builtinToolView({ name: "codemode", args: {}, result: {}, details: { calls } }, null)?.meta,
    ).toContain("3 calls");
  });
});

describe("toolOutputForDisplay", () => {
  it("drops codemode's header only", () => {
    expect(
      toolOutputForDisplay("codemode", "Script completed\nWall time 0.1 seconds\nOutput:\nhi"),
    ).toBe("hi");
    expect(toolOutputForDisplay("bash", "Script completed\nx")).toBe("Script completed\nx");
  });
});
