import type { McpState } from "@pifi/pi-runtime";
import type { Panel, UINode, UIRow } from "@pifi/protocol";

/** The generic MCP tracker's slot, where the host-offered chips live. */
export const MCP_SLOT = "@slot/mcp";
/** The Inspector's MCP tab, the same view as the chip's. */
export const MCP_TAB_SLOT = "@slot/mcp-tab";
const GENERIC = "generic";

type OfferedPanel = Omit<Panel, "sessionId" | "updatedAt">;

/**
 * The composer chip for Pi's built-in MCP: each configured server as connected, connecting, not
 * connected or disabled, with Reconnect and (RPC sessions only) Sign in. Pi reports no reason for
 * a server being down, so none is guessed. No node hides the chip.
 */
export function mcpPanel(state: McpState | null, transport: "rpc" | "terminal"): OfferedPanel {
  const hidden: OfferedPanel = {
    adapterId: GENERIC,
    slot: MCP_SLOT,
    title: "MCP",
    node: null,
    webRenderer: false,
    mobileFallback: null,
    contribution: { id: "mcp", placement: "composer.tracker" },
  };
  if (!state?.builtin || state.servers.length === 0) return hidden;

  type ServerView = "not connected" | "connecting…" | "connected" | "disabled";
  const stateOf = (s: McpState["servers"][number]): ServerView =>
    !s.enabled
      ? "disabled"
      : s.tools > 0
        ? "connected"
        : state.starting
          ? "connecting…"
          : "not connected";
  const rank: Record<ServerView, number> = {
    "not connected": 0,
    "connecting…": 1,
    connected: 2,
    disabled: 3,
  };
  const servers = state.servers
    .map((s) => ({ s, state: stateOf(s) }))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.s.name.localeCompare(b.s.name));
  const enabled = servers.filter((x) => x.s.enabled);
  const connected = enabled.filter((x) => x.state === "connected");
  const down = enabled.filter((x) => x.state === "not connected");

  const rows: UIRow[] = servers.map(({ s, state: st }) => {
    const actions: NonNullable<UIRow["actions"]> = [];
    if (st === "not connected") {
      actions.push({ id: `mcp.reconnect:${s.name}`, label: "Reconnect" });
      if (s.oauth && transport === "rpc")
        actions.push({ id: `mcp.login:${s.name}`, label: "Sign in", tone: "primary" });
    }
    const meta = [s.tools > 0 ? `${s.tools} tools` : null, s.exposure].filter(Boolean).join(" · ");
    return {
      title: s.name,
      status: st,
      tone: st === "connected" ? "success" : st === "not connected" ? "warning" : "muted",
      ...(meta ? { meta } : {}),
      ...(actions.length > 0 ? { actions } : {}),
    };
  });

  const children: UINode[] = [{ t: "rows", rows }];
  // Each server's tools (and what it offers), folded until opened.
  for (const { s } of servers) {
    if (s.toolList.length === 0 && !s.description) continue;
    const inner: UINode[] = [];
    if (s.description) inner.push({ t: "text", text: s.description, tone: "muted" });
    if (s.toolList.length > 0)
      inner.push({
        t: "table",
        columns: ["Tool", "What it does"],
        rows: s.toolList.map((tool) => [tool.name, tool.description]),
      });
    if (s.tools > s.toolList.length)
      inner.push({ t: "text", text: `${s.tools - s.toolList.length} more tools`, tone: "muted" });
    children.push({
      t: "section",
      title: s.tools > 0 ? `${s.name} · ${s.tools} tools` : s.name,
      collapsible: true,
      open: false,
      children: inner,
    });
  }
  if (transport === "terminal")
    for (const { s } of down.filter((x) => x.s.oauth).slice(0, 3))
      children.push({
        t: "text",
        text: `Sign in from the terminal: /mcp login ${s.name}`,
        tone: "muted",
      });
  if (down.length > 0)
    children.push({
      t: "text",
      text: "Pi does not report why a server is down; Reconnect tells you.",
      tone: "muted",
    });

  return {
    ...hidden,
    node: { t: "section", children },
    mobileFallback: rows
      .map((r) => `${r.title}: ${r.status}`)
      .join("\n")
      .slice(0, 2000),
    contribution: {
      id: "mcp",
      placement: "composer.tracker",
      order: 40,
      tracker: {
        count: `${connected.length}/${enabled.length}`,
        role: "metric",
        ...(down.length > 0
          ? { status: "attention" as const, step: `${down.length} need attention` }
          : connected.length === enabled.length && enabled.length > 0
            ? { status: "ok" as const }
            : {}),
      },
    },
  };
}

/** The chip's view as the Inspector's MCP tab (hidden with the chip). */
export function mcpTabPanel(chip: OfferedPanel): OfferedPanel {
  return {
    adapterId: chip.adapterId,
    slot: MCP_TAB_SLOT,
    title: "MCP",
    node: chip.node,
    webRenderer: false,
    mobileFallback: chip.mobileFallback,
    contribution: { id: "mcp-tab", placement: "session.panel" },
  };
}
