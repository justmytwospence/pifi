import type { Session, SessionMcp, SessionMcpDetail } from "@pifi/protocol";
import { Plug } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Overlay";
import { Popover, type PopoverTriggerProps } from "../../components/ui/Popover";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../sync/api";
import { toastOutcome } from "./adapterActions";
import { codeApi } from "./api";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";
import { isLive } from "./model";

/** Servers connected, enabled (not disabled) and down (not connected). */
export function mcpCounts(mcp: SessionMcp): { connected: number; enabled: number; down: number } {
  const enabled = mcp.servers.filter((s) => s.state !== "disabled");
  return {
    connected: enabled.filter((s) => s.state === "connected").length,
    enabled: enabled.length,
    down: enabled.filter((s) => s.state === "not_connected").length,
  };
}

/** The chip and tab show only while Pi is live and its built-in MCP has servers. */
export function hasMcp(session: Session): boolean {
  return isLive(session) && (session.mcp?.servers.length ?? 0) > 0;
}

const STATE_LABEL = {
  connected: "connected",
  connecting: "connecting…",
  not_connected: "not connected",
  disabled: "disabled",
} as const;
const STATE_TONE = {
  connected: "text-success",
  connecting: "text-muted",
  not_connected: "text-warning",
  disabled: "text-subtle",
} as const;

/** Each server with its state, Reconnect and Sign in, and what it offers. */
export function McpView({ ctx }: { ctx: SessionContext }) {
  const { session } = ctx;
  const mcp = session.mcp;
  const [detail, setDetail] = useState<SessionMcpDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = JSON.stringify(mcp);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the servers change
  useEffect(() => {
    let live = true;
    codeApi.mcp(session.id).then(
      (d) => {
        if (!live) return;
        setDetail(d);
        setError(null);
      },
      (e) => live && setError(e),
    );
    return () => {
      live = false;
    };
  }, [session.id, key]);
  if (!mcp) return null;
  const locked = session.readOnly || ctx.link !== "connected";
  const run = async (server: string, verb: "reconnect" | "login") => {
    setBusy(server);
    try {
      toastOutcome(await codeApi.mcpAction(session.id, server, verb));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const anyDown = mcp.servers.some((s) => s.state === "not_connected");
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <ul className="flex flex-col gap-1.5">
        {mcp.servers.map((s) => {
          const meta = [s.tools > 0 ? `${s.tools} tools` : null, s.exposure]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={s.name} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-text">{s.name}</span>
              <span className={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</span>
              {meta && <span className="min-w-0 truncate text-xs text-muted">{meta}</span>}
              {s.state === "not_connected" && (
                <span className="ml-auto inline-flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked || busy === s.name}
                    onClick={() => void run(s.name, "reconnect")}
                  >
                    Reconnect
                  </Button>
                  {s.oauth && mcp.signIn && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={locked || busy === s.name}
                      onClick={() => void run(s.name, "login")}
                    >
                      Sign in
                    </Button>
                  )}
                </span>
              )}
              {s.state === "not_connected" && s.oauth && !mcp.signIn && (
                <span className="basis-full text-xs text-muted">
                  Sign in from the terminal: /mcp login {s.name}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {anyDown && (
        <p className="text-xs text-muted">
          Pi does not report why a server is down; Reconnect tells you.
        </p>
      )}
      {error !== null && (
        <p className="text-xs text-muted">Could not load the tool lists: {errorMessage(error)}</p>
      )}
      {detail?.servers.map((d) => {
        const summary = mcp.servers.find((s) => s.name === d.name);
        if (d.tools.length === 0 && !d.description) return null;
        const more = (summary?.tools ?? 0) - d.tools.length;
        return (
          <details key={d.name} className="min-w-0">
            <summary className="cursor-pointer text-text">
              {summary && summary.tools > 0 ? `${d.name} · ${summary.tools} tools` : d.name}
            </summary>
            {d.description && <p className="mt-1 text-xs text-muted">{d.description}</p>}
            {d.tools.length > 0 && (
              <table className="mt-2 w-full text-left text-xs">
                <thead className="text-muted">
                  <tr>
                    <th className="pr-3 font-medium">Tool</th>
                    <th className="font-medium">What it does</th>
                  </tr>
                </thead>
                <tbody>
                  {d.tools.map((t) => (
                    <tr key={t.name} className="align-top">
                      <td className="pr-3 font-mono break-all">{t.name}</td>
                      <td className="text-muted">{t.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {more > 0 && <p className="mt-1 text-xs text-muted">{more} more tools</p>}
          </details>
        );
      })}
    </div>
  );
}

const CHIP =
  "tap inline-flex h-8 shrink-0 items-center whitespace-nowrap gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors hover:bg-surface-2 hover:text-text";

/** Pi's built-in MCP in the status footer: how many servers are connected. */
export function McpChip({ ctx }: { ctx: SessionContext }) {
  const { mobile } = useCodeContext();
  const [open, setOpen] = useState(false);
  const mcp = ctx.session.mcp;
  if (!mcp || !hasMcp(ctx.session)) return null;
  const { connected, enabled, down } = mcpCounts(mcp);
  const label = `MCP: ${connected} of ${enabled} servers connected`;
  const trigger = (p?: Partial<PopoverTriggerProps>) => (
    <button
      type="button"
      {...p}
      aria-label={label}
      title={down > 0 ? `${label} · ${down} need attention` : label}
      className={cn(CHIP, down > 0 ? "text-warning" : "text-muted")}
    >
      <Plug aria-hidden className="size-3.5 shrink-0" />
      <span>MCP</span>
      <span className="tabular-nums">
        {connected}/{enabled}
      </span>
    </button>
  );
  if (mobile)
    return (
      <>
        {trigger({
          onClick: () => setOpen(true),
          "aria-haspopup": "dialog",
          "aria-expanded": open,
        })}
        <Sheet open={open} onClose={() => setOpen(false)} title="MCP">
          <McpView ctx={ctx} />
        </Sheet>
      </>
    );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="start"
      label="MCP"
      className="w-[min(28rem,calc(100vw-2rem))]"
      fitViewport
      trigger={(p) => trigger(p)}
    >
      <McpView ctx={ctx} />
    </Popover>
  );
}
