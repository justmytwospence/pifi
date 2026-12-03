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
 * connected or disabled. A down server carries the reason Pi last gave in a message (`notes`),
 * never a guess. Null hides the chip.
 */
export function mcpSummary(
  state: McpState | null,
  opts: {
    transport: "rpc" | "terminal";
    notes?: ReadonlyMap<string, string>;
    signInFlow?: boolean;
  },
): SessionMcp | null {
  if (!state?.builtin || state.servers.length === 0) return null;
  return {
    servers: ordered(state).map(({ s, state: st }) => {
      const note = st === "not_connected" ? noteFor(opts.notes, s.name) : undefined;
      return {
        name: s.name,
        state: st,
        tools: s.tools,
        exposure: s.exposure,
        oauth: s.oauth,
        ...(note ? { note } : {}),
      };
    }),
    signIn: opts.transport === "rpc",
    ...(opts.signInFlow === true ? { signInFlow: true } : {}),
  };
}

/** Server names compare with `-` and `_` alike, as Pi's tool namespaces do. */
export const normalizeServer = (name: string): string => name.trim().replace(/-/g, "_");

function noteFor(notes: ReadonlyMap<string, string> | undefined, name: string): string | undefined {
  if (!notes) return undefined;
  const key = normalizeServer(name);
  for (const [n, text] of notes) if (normalizeServer(n) === key) return text;
  return undefined;
}

/** A short, readable reason from Pi's own wording ("needs sign-in", "failed: ..."). */
export function noteText(text: string): string {
  const t = text.trim();
  const out = /^needs sign-in$/i.test(t)
    ? "Needs sign-in"
    : /^failed:\s*/i.test(t)
      ? `Failed: ${t.replace(/^failed:\s*/i, "")}`
      : t.charAt(0).toUpperCase() + t.slice(1);
  return out.slice(0, 300);
}

/**
 * Pi's startup warning lists the servers that need attention, one per line:
 * `MCP servers need attention:\n  inoreader: needs sign-in\nRun /mcp to fix.`
 */
export function parseMcpAttention(message: string): Map<string, string> | null {
  if (!message.startsWith("MCP servers need attention:")) return null;
  const notes = new Map<string, string>();
  for (const line of message.split("\n").slice(1)) {
    const m = /^\s+([A-Za-z0-9_-]+): (.+)$/.exec(line);
    if (m) notes.set(m[1]!, noteText(m[2]!));
  }
  return notes;
}

/** The note a failed reconnect leaves on the server's row. */
export function reconnectNote(message: string): string {
  return /requires sign-in/i.test(message) ? "Needs sign-in" : noteText(message);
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
