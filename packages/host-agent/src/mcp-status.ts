import type { McpState } from "@pifi/pi-runtime";
import type { Panel, SessionMcp, SessionMcpDetail } from "@pifi/protocol";

/** COMPAT(mcp-panels): remove after 2027-03-01. The old generic tracker's slot. */
export const MCP_SLOT = "@slot/mcp";
/** COMPAT(mcp-panels): remove after 2027-03-01. The old Inspector tab's slot. */
export const MCP_TAB_SLOT = "@slot/mcp-tab";
const GENERIC = "generic";

type OfferedPanel = Omit<Panel, "sessionId" | "updatedAt">;

/**
 * COMPAT(mcp-panels): remove after 2027-03-01. Hidden forms of the panels earlier hosts offered
 * for MCP, so a coordinator that kept them drops them now that the web draws MCP itself.
 */
export function retiredMcpPanels(): OfferedPanel[] {
  const base = {
    adapterId: GENERIC,
    title: "MCP",
    node: null,
    webRenderer: false,
    mobileFallback: null,
  };
  return [
    { ...base, slot: MCP_SLOT, contribution: { id: "mcp", placement: "composer.tracker" } },
    { ...base, slot: MCP_TAB_SLOT, contribution: { id: "mcp-tab", placement: "session.panel" } },
  ];
}

type ServerView = SessionMcp["servers"][number]["state"];
const RANK: Record<ServerView, number> = {
  not_connected: 0,
  connecting: 1,
  connected: 2,
  disabled: 3,
};

function ordered(state: McpState) {
  return state.servers
    .map((s) => ({
      s,
      state: (!s.enabled
        ? "disabled"
        : s.tools > 0
          ? "connected"
          : state.starting
            ? "connecting"
            : "not_connected") as ServerView,
    }))
    .sort((a, b) => RANK[a.state] - RANK[b.state] || a.s.name.localeCompare(b.s.name));
}

/**
 * Pi's built-in MCP as the Session reports it: each configured server connected, connecting, not
 * connected or disabled. Pi reports no reason for a server being down, so none is guessed. Null
 * hides the chip.
 */
export function mcpSummary(
  state: McpState | null,
  transport: "rpc" | "terminal",
): SessionMcp | null {
  if (!state?.builtin || state.servers.length === 0) return null;
  return {
    servers: ordered(state).map(({ s, state: st }) => ({
      name: s.name,
      state: st,
      tools: s.tools,
      exposure: s.exposure,
      oauth: s.oauth,
    })),
    signIn: transport === "rpc",
  };
}

/** What each server offers, in the summary's order, for the chip's detail. */
export function mcpDetail(state: McpState | null): SessionMcpDetail {
  if (!state?.builtin) return { servers: [] };
  return {
    servers: ordered(state).map(({ s }) => ({
      name: s.name,
      description: s.description ?? null,
      tools: s.toolList,
    })),
  };
}
