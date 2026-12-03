import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mcpStateReporter, readMcpState } from "../src/bridge/mcp-state.js";
import { parseMcpState } from "../src/bridge-wire.js";

const BUILTIN = { sourceInfo: { path: "builtin:mcp" } };
const saved = process.env.PI_CODING_AGENT_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = saved;
});

function setup(user: object, project?: object) {
  const root = mkdtempSync(join(tmpdir(), "mcp-state-"));
  const agent = join(root, "agent");
  const cwd = join(root, "proj");
  mkdirSync(agent, { recursive: true });
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: user }));
  if (project) writeFileSync(join(cwd, ".pi", "mcp.json"), JSON.stringify({ mcpServers: project }));
  process.env.PI_CODING_AGENT_DIR = agent;
  return cwd;
}

const pi = (tools: object[] = [], commands: object[] = [{ name: "mcp", ...BUILTIN }]) => ({
  getCommands: () => commands,
  getAllTools: () => tools,
});
const tool = (ns: string, exposure = "codemode", name = `${ns}__t`) => ({
  name,
  description: "Does a thing.\nMore.",
  exposure,
  namespace: { name: ns },
  ...BUILTIN,
});

describe("readMcpState", () => {
  it("counts a server's tools as connected and flags oauth servers", () => {
    const cwd = setup({ a: { command: "x" }, b: { url: "https://b" } });
    const state = readMcpState(
      pi([
        tool("mcp__a", "codemode", "mcp__a__search"),
        tool("mcp__a", "codemode", "mcp__a__fetch"),
        tool("mcp__a", "hidden"),
      ]),
      { cwd },
      0,
      1000,
    );
    expect(state.builtin).toBe(true);
    expect(state.servers).toEqual([
      expect.objectContaining({
        name: "a",
        tools: 2,
        oauth: false,
        kind: "stdio",
        toolList: [
          { name: "fetch", description: "Does a thing." },
          { name: "search", description: "Does a thing." },
        ],
      }),
      expect.objectContaining({ name: "b", tools: 0, oauth: true, kind: "http" }),
    ]);
    expect(parseMcpState({ type: "mcp_state", ...state })).toEqual(state);
  });

  it("applies a project override only in a trusted project", () => {
    const cwd = setup({ b: { url: "https://b" } }, { b: { enabled: false } });
    const untrusted = readMcpState(pi(), { cwd, isProjectTrusted: () => false }, 0);
    expect(untrusted.servers[0]?.enabled).toBe(true);
    const trusted = readMcpState(pi(), { cwd, isProjectTrusted: () => true }, 0);
    expect(trusted.servers[0]).toMatchObject({ enabled: false, kind: "http" });
  });

  it("reports nothing when another extension owns /mcp", () => {
    const cwd = setup({ a: { command: "x" } });
    const other = pi([], [{ name: "mcp", sourceInfo: { path: "/ext/mcp-adapter.ts" } }]);
    expect(readMcpState(other, { cwd }, 0)).toEqual({
      builtin: false,
      starting: false,
      servers: [],
    });
  });

  it("is starting for 20 seconds", () => {
    const cwd = setup({ a: { command: "x" } });
    expect(readMcpState(pi(), { cwd }, 0, 19_000).starting).toBe(true);
    expect(readMcpState(pi(), { cwd }, 0, 21_000).starting).toBe(false);
  });
});

describe("mcpStateReporter", () => {
  it("sends once, skips an unchanged state and resends on flush", () => {
    vi.useFakeTimers();
    const cwd = setup({ a: { command: "x" } });
    const sent: unknown[] = [];
    const reporter = mcpStateReporter(
      pi(),
      () => ({ cwd }),
      (f) => void sent.push(f),
    );
    reporter.start();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(1);
    reporter.flush();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ type: "mcp_state", builtin: true });
    reporter.stop();
    vi.useRealTimers();
  });
});
