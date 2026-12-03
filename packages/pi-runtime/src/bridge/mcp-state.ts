/**
 * What Pi's built-in MCP support looks like from outside. The built-in extension publishes no
 * state, so this is derived from public data: the servers `mcp.json` configures, the tools that
 * `builtin:mcp` registered (a server with tools is connected) and the registered `/mcp` command
 * (another extension that owns it replaces the built-in support). It imports only Node built-ins:
 * the bridge scripts run outside the workspace.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface McpServerState {
  name: string;
  kind: "stdio" | "http";
  enabled: boolean;
  exposure: string;
  /** Connected, non-hidden tools; 0 when the server is not connected. */
  tools: number;
  /** The connected tools by their own name (without `mcp__<server>__`), with a short description. */
  toolList: { name: string; description: string }[];
  /** What the server offers, from its config. */
  description?: string;
  /** An http server with no Authorization header: it may sign in with OAuth. */
  oauth: boolean;
  source: "user" | "project" | "extension";
}

export interface McpState {
  builtin: boolean;
  starting: boolean;
  servers: McpServerState[];
}

const BUILTIN_SOURCE = "builtin:mcp";
const STARTING_MS = 20_000;
const MAX_SERVERS = 64;
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TOOLS_LISTED = 200;
const firstLine = (text: unknown, max: number): string =>
  typeof text === "string"
    ? (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, max)
    : "";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const normalize = (name: string): string => name.trim().replace(/-/g, "_");

const fileCache = new Map<string, { mtimeMs: number; servers: Record<string, unknown> }>();

/** The `mcpServers` object of one config file, cached by mtime; {} when missing or broken. */
function readServers(file: string): Record<string, unknown> {
  try {
    const { mtimeMs } = statSync(file);
    const cached = fileCache.get(file);
    if (cached?.mtimeMs === mtimeMs) return cached.servers;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: unknown };
    const servers = isRecord(parsed?.mcpServers) ? parsed.mcpServers : {};
    fileCache.set(file, { mtimeMs, servers });
    return servers;
  } catch {
    fileCache.delete(file);
    return {};
  }
}

function agentDir(): string {
  const env = process.env.PI_CODING_AGENT_DIR;
  if (env) return env.startsWith("~/") ? join(homedir(), env.slice(2)) : env;
  return join(homedir(), ".pi", "agent");
}

type Config = Record<string, unknown>;

function describe(
  name: string,
  config: Config,
  source: McpServerState["source"],
): Omit<McpServerState, "tools" | "toolList"> {
  const url = typeof config.url === "string";
  const type = config.type;
  const kind = url || type === "http" || type === "streamable-http" ? "http" : "stdio";
  const headers = isRecord(config.headers) ? Object.keys(config.headers) : [];
  return {
    name,
    kind,
    enabled: config.enabled !== false,
    exposure: typeof config.exposure === "string" ? config.exposure.slice(0, 40) : "codemode",
    oauth: kind === "http" && !headers.some((h) => h.toLowerCase() === "authorization"),
    source,
    ...(firstLine(config.description, 200)
      ? { description: firstLine(config.description, 200) }
      : {}),
  };
}

/** Never throws: anything unreadable leaves that part out. */
export function readMcpState(pi: any, ctx: any, startedAt: number, now = Date.now()): McpState {
  const none: McpState = { builtin: false, starting: false, servers: [] };
  try {
    const mcp = ((pi.getCommands?.() ?? []) as any[]).filter((c) => c?.name === "mcp");
    if (mcp.length === 0 || !mcp.every((c) => c?.sourceInfo?.path === BUILTIN_SOURCE)) return none;
  } catch {
    return none;
  }

  // Configured servers: the user file, then the trusted project's (an entry with no command, url
  // or type only overrides enabled and exposure of the user's entry).
  const configured = new Map<
    string,
    { name: string; config: Config; source: "user" | "project" }
  >();
  const add = (servers: Record<string, unknown>, source: "user" | "project") => {
    for (const [name, raw] of Object.entries(servers)) {
      if (!isRecord(raw)) continue;
      const key = normalize(name);
      const previous = configured.get(key);
      const override = !("command" in raw) && !("url" in raw) && !("type" in raw);
      if (source === "project" && override && previous) {
        const merged: Config = { ...previous.config };
        if ("enabled" in raw) merged.enabled = raw.enabled;
        if ("exposure" in raw) merged.exposure = raw.exposure;
        configured.set(key, { ...previous, config: merged });
      } else configured.set(key, { name, config: raw, source });
    }
  };
  try {
    add(readServers(join(agentDir(), "mcp.json")), "user");
    if (ctx?.isProjectTrusted?.() === true && typeof ctx.cwd === "string")
      add(readServers(join(ctx.cwd, ".pi", "mcp.json")), "project");
  } catch {
    // keep what was read
  }

  const servers = new Map<string, Omit<McpServerState, "tools" | "toolList">>();
  for (const [key, { name, config, source }] of configured)
    servers.set(key, describe(name, config, source));
  try {
    for (const entry of (pi.getMcpServers?.() ?? []) as any[]) {
      if (typeof entry?.name !== "string" || !isRecord(entry.config)) continue;
      const key = normalize(entry.name);
      if (!servers.has(key)) servers.set(key, describe(entry.name, entry.config, "extension"));
    }
  } catch {
    // none
  }

  const tools = new Map<string, number>();
  const toolLists = new Map<string, { name: string; description: string }[]>();
  try {
    for (const tool of (pi.getAllTools?.() ?? []) as any[]) {
      if (tool?.exposure === "hidden" || tool?.sourceInfo?.path !== BUILTIN_SOURCE) continue;
      const ns = String(tool?.namespace?.name ?? "");
      if (!ns.startsWith("mcp__") || ns.length === 5) continue;
      const key = normalize(ns.slice(5));
      tools.set(key, (tools.get(key) ?? 0) + 1);
      const list = toolLists.get(key) ?? [];
      if (list.length < MAX_TOOLS_LISTED) {
        const full = String(tool?.name ?? "");
        const prefix = `${ns}__`;
        list.push({
          name: (full.startsWith(prefix) ? full.slice(prefix.length) : full).slice(0, 128),
          description: firstLine(tool?.description, 160),
        });
      }
      toolLists.set(key, list);
    }
  } catch {
    // none
  }
  for (const key of tools.keys()) {
    if (!servers.has(key))
      servers.set(key, {
        name: key,
        kind: "stdio",
        enabled: true,
        exposure: "codemode",
        oauth: false,
        source: "extension",
      });
  }

  const list = [...servers.entries()]
    .filter(([, s]) => NAME.test(s.name))
    .map(([key, s]) => ({
      ...s,
      tools: Math.min(tools.get(key) ?? 0, 10000),
      toolList: (toolLists.get(key) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_SERVERS);
  return { builtin: true, starting: now - startedAt < STARTING_MS, servers: list };
}

/** Sends the state when it changes, re-checking every few seconds (connections come and go). */
export function mcpStateReporter(
  pi: any,
  getCtx: () => any,
  send: (frame: object) => boolean | void,
): { start(): void; flush(): void; stop(): void } {
  let startedAt = Date.now();
  let last: string | undefined;
  let announced = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const emit = (force: boolean) => {
    try {
      const state = readMcpState(pi, getCtx(), startedAt);
      const json = JSON.stringify(state);
      if (!force && json === last) return;
      // Nothing to say, and nothing earlier to take back, for a Pi with no built-in MCP.
      const quiet = !state.builtin && !announced;
      last = json;
      if (quiet) return;
      if (state.builtin) announced = true;
      send({ type: "mcp_state", ...state });
    } catch {
      // never throw into Pi
    }
  };
  return {
    start() {
      startedAt = Date.now();
      last = undefined;
      announced = false;
      if (timer) clearInterval(timer);
      emit(true);
      timer = setInterval(() => emit(false), 5000);
      timer.unref?.();
    },
    flush() {
      if (last !== undefined) emit(true);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
