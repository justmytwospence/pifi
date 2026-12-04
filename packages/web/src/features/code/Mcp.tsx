import type { McpSignIn, Session, SessionMcp, SessionMcpDetail } from "@pifi/protocol";
import { Plug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Overlay";
import { Popover, type PopoverTriggerProps } from "../../components/ui/Popover";
import { Spinner } from "../../components/ui/Spinner";
import { TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { toastOutcome } from "./adapterActions";
import { codeApi } from "./api";
import { useCodeContext } from "./context";
import { type SessionContext, useSessionContext } from "./hooks";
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

type RowResult = { tone: "error" | "info"; text: string };

/** The address Pi's sign-in redirects to: loopback, carrying the result. */
export function isRedirectUrl(text: string): boolean {
  try {
    const u = new URL(text.trim());
    return (
      u.protocol === "http:" &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost") &&
      (u.searchParams.has("code") || u.searchParams.has("error"))
    );
  } catch {
    return false;
  }
}

/** Each server with its state, why it is down, Reconnect and Sign in, and what it offers. */
export function McpView({ ctx }: { ctx: SessionContext }) {
  const { session } = ctx;
  const mcp = session.mcp;
  const [detail, setDetail] = useState<SessionMcpDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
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
  const [query, setQuery] = useState("");
  if (!mcp) return null;
  const counts = mcpCounts(mcp);
  const q = query.trim().toLowerCase();
  const toolCount = mcp.servers.reduce((n, s) => n + s.tools, 0);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-2 rounded-xl px-3 py-2",
          counts.down > 0 ? "bg-warning-soft" : "bg-surface",
        )}
      >
        <Plug aria-hidden className="size-4 shrink-0 text-muted" />
        <span className="font-medium">
          {counts.connected} of {counts.enabled} servers connected
        </span>
        {counts.down > 0 && <span className="text-warning">{counts.down} down</span>}
        <span className="text-xs text-muted">{toolCount} tools</span>
      </div>
      <McpServerList ctx={ctx} />
      {detail?.servers.some((d) => d.tools.length > 0) && (
        <TextInput
          type="search"
          aria-label="Search tools"
          placeholder="Search tools"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-9 w-full rounded-lg border-transparent bg-surface"
        />
      )}
      {error !== null && (
        <p className="text-xs text-muted">Could not load the tool lists: {errorMessage(error)}</p>
      )}
      {q &&
        detail &&
        !detail.servers.some((d) =>
          d.tools.some((t) => `${t.name} ${t.description ?? ""}`.toLowerCase().includes(q)),
        ) && <p className="text-xs text-muted">No tools match.</p>}
      {detail?.servers.map((d) => {
        const summary = mcp.servers.find((s) => s.name === d.name);
        if (d.tools.length === 0 && !d.description) return null;
        const tools = q
          ? d.tools.filter((t) => `${t.name} ${t.description ?? ""}`.toLowerCase().includes(q))
          : d.tools;
        if (q && tools.length === 0) return null;
        const more = q ? 0 : (summary?.tools ?? 0) - d.tools.length;
        return (
          <details
            key={`${d.name}:${q ? "q" : ""}`}
            open={q ? true : undefined}
            className="min-w-0"
          >
            <summary className="cursor-pointer text-text">
              {summary && summary.tools > 0 ? `${d.name} · ${summary.tools} tools` : d.name}
            </summary>
            {d.description && <p className="mt-1 text-xs text-muted">{d.description}</p>}
            {tools.length > 0 && (
              <table className="mt-2 w-full text-left text-xs">
                <thead className="text-muted">
                  <tr>
                    <th className="pr-3 font-medium">Tool</th>
                    <th className="font-medium">What it does</th>
                  </tr>
                </thead>
                <tbody>
                  {tools.map((t) => (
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

/** Live server status and recovery actions, shared by the MCP pane and transcript warnings. */
export function McpServerList({
  ctx,
  onlyDisconnected = false,
}: {
  ctx: SessionContext;
  onlyDisconnected?: boolean;
}) {
  const { session } = ctx;
  const mcp = session.mcp;
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, RowResult | undefined>>({});
  const [signingIn, setSigningIn] = useState<string | null>(null);
  if (!mcp) return null;
  const locked = session.readOnly || ctx.link !== "connected";
  const setResult = (server: string, r: RowResult | undefined) =>
    setResults((prev) => ({ ...prev, [server]: r }));
  const reconnect = async (server: string) => {
    setBusy(server);
    setResult(server, undefined);
    try {
      const r = await codeApi.mcpAction(session.id, server, "reconnect");
      const outcome = r.result?.outcome;
      if (!outcome?.message) setResult(server, { tone: "info", text: "Pi did not answer." });
      else if (outcome.tone === "error")
        setResult(server, { tone: "error", text: outcome.message });
      else if (outcome.tone === "success") toast.success(outcome.message);
      else setResult(server, { tone: "info", text: outcome.message });
    } catch (e) {
      setResult(server, { tone: "error", text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  const login = async (server: string) => {
    setBusy(server);
    try {
      toastOutcome(await codeApi.mcpAction(session.id, server, "login"));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <ul className="flex flex-col gap-2">
      {(onlyDisconnected
        ? mcp.servers.filter((s) => s.state === "not_connected")
        : mcp.servers
      ).map((s) => {
        const meta = [s.tools > 0 ? `${s.tools} tools` : null, s.exposure]
          .filter(Boolean)
          .join(" · ");
        const result = results[s.name];
        return (
          <li key={s.name} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-text">{s.name}</span>
            <span className={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</span>
            {meta && <span className="min-w-0 truncate text-xs text-muted">{meta}</span>}
            {s.state === "not_connected" && (
              <span className="ml-auto inline-flex items-center gap-1">
                <Button
                  className="min-h-11 px-3"
                  size="sm"
                  variant="ghost"
                  busy={busy === s.name}
                  disabled={locked || signingIn === s.name}
                  onClick={() => void reconnect(s.name)}
                >
                  {busy === s.name ? "Reconnecting…" : "Reconnect"}
                </Button>
                {s.oauth && (mcp.signInFlow || mcp.signIn) && (
                  <Button
                    className="min-h-11 px-3"
                    size="sm"
                    variant={s.note === "Needs sign-in" ? "primary" : "ghost"}
                    disabled={locked || busy === s.name || signingIn === s.name}
                    onClick={() => (mcp.signInFlow ? setSigningIn(s.name) : void login(s.name))}
                  >
                    Sign in
                  </Button>
                )}
              </span>
            )}
            {s.state === "not_connected" && s.note && (
              <span className="basis-full text-xs text-warning">{s.note}</span>
            )}
            {result && (
              <span
                role={result.tone === "error" ? "alert" : "status"}
                className={cn(
                  "basis-full text-xs break-words",
                  result.tone === "error" ? "text-danger" : "text-muted",
                )}
              >
                {result.text}
              </span>
            )}
            {s.state === "not_connected" && s.oauth && !mcp.signIn && !mcp.signInFlow && (
              <span className="basis-full text-xs text-muted">
                Sign in from the terminal: /mcp login {s.name}
              </span>
            )}
            {signingIn === s.name && (
              <McpSignInPanel ctx={ctx} server={s.name} onClose={() => setSigningIn(null)} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Recovery for a historical attention notice, using the current session state. */
export function McpNoticeRecovery({
  sessionId,
  readOnly,
}: {
  sessionId: string;
  readOnly: string | null;
}) {
  const session = useSyncStore((s) => s.sessions[sessionId]);
  const ctx = useSessionContext(session);
  if (!ctx || readOnly || !ctx.session.mcp) return null;
  if (!ctx.session.mcp.servers.some((s) => s.state === "not_connected")) {
    return <p className="text-xs text-muted">MCP servers are connected.</p>;
  }
  return (
    <section
      aria-label="MCP servers need attention"
      className="rounded-md border border-border bg-surface p-3"
    >
      <h3 className="mb-2 text-sm font-medium">MCP servers need attention</h3>
      <McpServerList ctx={ctx} onlyDisconnected />
    </section>
  );
}

/** Sign in to one server: open Pi's page, then paste back the address the browser lands on. */
function McpSignInPanel({
  ctx,
  server,
  onClose,
}: {
  ctx: SessionContext;
  server: string;
  onClose: () => void;
}) {
  const { session } = ctx;
  const [flow, setFlow] = useState<McpSignIn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [posting, setPosting] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const flowRef = useRef<McpSignIn | null>(null);
  flowRef.current = flow;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the sign-in
  useEffect(() => {
    let live = true;
    setFlow(null);
    setError(null);
    setPasted("");
    setInvalid(false);
    codeApi.mcpSignIn(session.id, server).then(
      (f) => live && setFlow(f),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
      const f = flowRef.current;
      if (f && (f.state === "starting" || f.state === "waiting"))
        void codeApi.mcpSignInCancel(session.id, server, f.flowId).catch(() => {});
    };
  }, [session.id, server, attempt]);

  const flowId = flow?.flowId;
  const waiting = flow?.state === "waiting";
  useEffect(() => {
    if (!flowId || !waiting || posting) return;
    const t = window.setInterval(() => {
      codeApi.mcpSignInStatus(session.id, server, flowId).then(
        (f) => setFlow(f),
        () => {},
      );
    }, 2000);
    return () => window.clearInterval(t);
  }, [session.id, server, flowId, waiting, posting]);

  const state = flow?.state;
  const live = session.mcp?.servers.find((x) => x.name === server);
  const connected = state === "signed_in" && live?.state === "connected";
  useEffect(() => {
    if (state === "cancelled") closeRef.current();
    if (!connected) return;
    const t = window.setTimeout(() => closeRef.current(), 3000);
    return () => window.clearTimeout(t);
  }, [state, connected]);

  const finish = async () => {
    if (!flow) return;
    if (!isRedirectUrl(pasted)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setPosting(true);
    try {
      setFlow(await codeApi.mcpSignInFinish(session.id, server, flow.flowId, pasted.trim()));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPosting(false);
    }
  };
  const cancel = async () => {
    const f = flowRef.current;
    flowRef.current = null;
    if (f) await codeApi.mcpSignInCancel(session.id, server, f.flowId).catch(() => {});
    onClose();
  };

  return (
    <div className="basis-full rounded-md border border-border bg-surface-2 p-3 text-xs">
      {error !== null ? (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-danger break-words">
            {error}
          </p>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </span>
        </div>
      ) : !flow ? (
        <span className="inline-flex items-center gap-2 text-muted">
          <Spinner /> Starting sign-in…
        </span>
      ) : flow.state === "waiting" || flow.state === "starting" ? (
        <div className="flex flex-col gap-2">
          <p className="font-medium text-text">Sign in to {server}</p>
          {flow.url && (
            <a
              href={flow.url}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonClasses("primary", "sm"), "self-start")}
            >
              Open the sign-in page
            </a>
          )}
          <p className="text-muted">
            After you approve access, the browser opens an address starting with http://127.0.0.1
            that will not load here. Copy it from the address bar and paste it below.
          </p>
          <TextInput
            aria-label="Address the browser opened"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="http://127.0.0.1:…/callback?code=…"
            value={pasted}
            onChange={(e) => {
              setPasted(e.target.value);
              setInvalid(false);
            }}
          />
          {invalid && (
            <p role="alert" className="text-danger">
              Paste the whole address; it starts with http://127.0.0.1.
            </p>
          )}
          <span className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" busy={posting} onClick={() => void finish()}>
              Finish sign-in
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void cancel()}>
              Cancel
            </Button>
          </span>
          {flow.message && <p className="text-muted">{flow.message}</p>}
          <p className="text-subtle">Signing in on the computer running Pi finishes on its own.</p>
        </div>
      ) : flow.state === "signed_in" ? (
        <p role="status" className="text-success">
          Signed in to {server}.{" "}
          {connected ? `Connected · ${live?.tools ?? 0} tools` : "Reconnecting…"}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-danger break-words">
            {flow.message ?? "Sign-in did not finish."}
          </p>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

const CHIP =
  "tap inline-flex h-8 shrink-0 items-center whitespace-nowrap gap-1.5 rounded-full px-2.5 text-xs font-semibold transition-colors hover:bg-surface-2 hover:text-text";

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
