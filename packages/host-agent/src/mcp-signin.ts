import { randomUUID } from "node:crypto";
import { PiRpcProcess, type PiRpcStartOptions, type PiUiRequest } from "@pifi/pi-runtime";
import { type McpSignIn, PiFiError } from "@pifi/protocol";

/** The part of `PiRpcProcess` a sign-in uses (tests supply a fake). */
export interface SignInProc {
  on(event: "ui_request", fn: (req: PiUiRequest) => void): unknown;
  on(event: "exit", fn: () => void): unknown;
  request(cmd: { type: string; [k: string]: unknown }, timeoutMs?: number): Promise<unknown>;
  respondUi(id: string, body: { value: string } | { cancelled: true }): Promise<void>;
  close(opts?: { graceMs?: number; termMs?: number }): Promise<unknown>;
}

export interface McpSignInsOptions {
  piBin?: string;
  env?: Record<string, string | undefined>;
  runtimeDir?: string;
  log: { warn(o: object, m: string): void };
  /** Tests inject a fake helper. */
  spawn?: (opts: PiRpcStartOptions) => Promise<SignInProc>;
  /** Called once when a flow ends signed in. */
  onSignedIn: (sessionId: string, server: string) => void;
}

const START_WAIT_MS = 30_000;
const COMPLETE_WAIT_MS = 40_000;
const FLOW_TTL_MS = 10 * 60_000;
const KEEP_DONE_MS = 5 * 60_000;

// Pi's wording (dist/extensions/mcp/index.js loginCommand); kept here, with tests on the exact text.
const URL_NOTICE = /^Sign in to MCP server "([^"]+)" in your browser:\n(\S+)/;
const SIGNED_IN = /^Signed in to MCP server /;
const CANCELLED = "Sign-in cancelled.";

/** A loopback redirect address that carries the authorization result. */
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

interface Flow {
  sessionId: string;
  server: string;
  view: McpSignIn;
  proc: SignInProc | null;
  inputId: string | null;
  waiters: Set<() => void>;
  expires: NodeJS.Timeout | null;
  doneAt: number | null;
  closing: Promise<void> | null;
}

const FINAL = new Set<McpSignIn["state"]>(["signed_in", "failed", "cancelled"]);

/**
 * Pi's own `/mcp login <server>`, run in a short-lived helper Pi (`pi --mode rpc --no-session`)
 * so it works for terminal and RPC sessions alike. Pi saves the tokens in the shared
 * `mcp-auth.json`; the session reconnects the server afterwards.
 */
export class McpSignIns {
  private readonly flows = new Map<string, Flow>();

  constructor(private readonly opts: McpSignInsOptions) {}

  async start(p: { sessionId: string; cwd: string; server: string }): Promise<McpSignIn> {
    this.prune();
    for (const [id, f] of this.flows) {
      if (f.sessionId === p.sessionId && f.server === p.server && !f.doneAt) {
        await this.finish(f, "cancelled", null).catch(() => {});
        this.flows.delete(id);
      }
    }
    const flowId = randomUUID().replace(/-/g, "");
    const flow: Flow = {
      sessionId: p.sessionId,
      server: p.server,
      view: { flowId, server: p.server, state: "starting", url: null, message: null },
      proc: null,
      inputId: null,
      waiters: new Set(),
      expires: null,
      doneAt: null,
      closing: null,
    };
    this.flows.set(flowId, flow);
    flow.expires = setTimeout(() => void this.cancelFlow(flow), FLOW_TTL_MS);
    flow.expires.unref?.();
    try {
      const spawn = this.opts.spawn ?? ((o) => PiRpcProcess.start(o) as Promise<SignInProc>);
      const proc = await spawn({
        piBin: this.opts.piBin,
        cwd: p.cwd,
        env: this.opts.env,
        runtimeDir: this.opts.runtimeDir,
        bridge: false,
        args: ["--no-session", "--no-skills", "--no-prompt-templates"],
      });
      flow.proc = proc;
      if (FINAL.has(flow.view.state)) {
        void this.closeProc(flow);
        return flow.view;
      }
      proc.on("ui_request", (req) => this.onUi(flow, req));
      proc.on("exit", () => {
        if (!FINAL.has(flow.view.state))
          void this.finish(flow, "failed", "Pi stopped before the sign-in finished.");
      });
      proc.request({ type: "prompt", message: `/mcp login ${p.server}` }, 0).then(
        () => {
          if (!FINAL.has(flow.view.state))
            void this.finish(flow, "failed", "Pi ended the sign-in without an answer.");
        },
        (err: unknown) => {
          if (!FINAL.has(flow.view.state)) void this.finish(flow, "failed", errorText(err));
        },
      );
    } catch (err) {
      await this.finish(flow, "failed", errorText(err));
      return flow.view;
    }
    await this.waitFor(flow, (v) => v.state !== "starting", START_WAIT_MS);
    if (flow.view.state === "starting")
      await this.finish(flow, "failed", "Pi did not start the sign-in within 30 seconds.");
    return flow.view;
  }

  status(sessionId: string, flowId: string): McpSignIn {
    return this.lookup(sessionId, flowId).view;
  }

  async complete(sessionId: string, flowId: string, redirectUrl: string): Promise<McpSignIn> {
    const flow = this.lookup(sessionId, flowId);
    if (flow.view.state !== "waiting") return flow.view;
    if (!isRedirectUrl(redirectUrl)) {
      throw new PiFiError(
        "invalid_request",
        "Paste the whole address the browser opened after you approved access. It starts with http://127.0.0.1.",
      );
    }
    if (!flow.inputId || !flow.proc) {
      throw new PiFiError(
        "conflict",
        "Pi is not ready for the address yet. Try again in a moment.",
      );
    }
    await flow.proc.respondUi(flow.inputId, { value: redirectUrl.trim() });
    flow.inputId = null;
    await this.waitFor(flow, (v) => FINAL.has(v.state), COMPLETE_WAIT_MS);
    if (!FINAL.has(flow.view.state))
      return { ...flow.view, message: "Still finishing the sign-in." };
    return flow.view;
  }

  cancel(sessionId: string, flowId: string): McpSignIn {
    const flow = this.lookup(sessionId, flowId);
    void this.cancelFlow(flow);
    return flow.view;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.flows.values()].map((f) => this.cancelFlow(f)));
  }

  private lookup(sessionId: string, flowId: string): Flow {
    this.prune();
    const flow = this.flows.get(flowId);
    if (!flow || flow.sessionId !== sessionId)
      throw new PiFiError("not_found", "This sign-in has ended. Start it again.");
    return flow;
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, f] of this.flows)
      if (f.doneAt !== null && now - f.doneAt > KEEP_DONE_MS) this.flows.delete(id);
  }

  private onUi(flow: Flow, req: PiUiRequest): void {
    if (FINAL.has(flow.view.state)) return;
    if (req.method === "notify" && typeof req.message === "string") {
      const url = URL_NOTICE.exec(req.message);
      if (url) {
        this.update(flow, { state: "waiting", url: url[2]! });
        return;
      }
      if (req.notifyType === "error") {
        void this.finish(flow, "failed", req.message);
      } else if (req.message === CANCELLED) {
        void this.finish(flow, "cancelled", null);
      } else if (SIGNED_IN.test(req.message)) {
        void this.finish(flow, "signed_in", req.message);
      }
      return;
    }
    if (req.method === "input") {
      flow.inputId = req.id;
      if (flow.view.url) this.update(flow, { state: "waiting" });
    }
  }

  private update(flow: Flow, patch: Partial<McpSignIn>): void {
    flow.view = { ...flow.view, ...patch };
    for (const w of [...flow.waiters]) w();
  }

  private waitFor(flow: Flow, done: (v: McpSignIn) => boolean, ms: number): Promise<void> {
    if (done(flow.view)) return Promise.resolve();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        flow.waiters.delete(check);
        resolve();
      };
      const check = () => {
        if (done(flow.view)) end();
      };
      const timer = setTimeout(end, ms);
      flow.waiters.add(check);
    });
  }

  private async finish(
    flow: Flow,
    state: "signed_in" | "failed" | "cancelled",
    message: string | null,
  ): Promise<void> {
    if (FINAL.has(flow.view.state)) return;
    flow.doneAt = Date.now();
    if (flow.expires) clearTimeout(flow.expires);
    flow.expires = null;
    this.update(flow, { state, message: message ? message.slice(0, 500) : null });
    if (state === "signed_in") this.opts.onSignedIn(flow.sessionId, flow.server);
    await this.closeProc(flow);
  }

  private async cancelFlow(flow: Flow): Promise<void> {
    if (FINAL.has(flow.view.state)) {
      await flow.closing;
      return;
    }
    if (flow.inputId && flow.proc) {
      await flow.proc.respondUi(flow.inputId, { cancelled: true }).catch(() => {});
      flow.inputId = null;
    }
    await this.finish(flow, "cancelled", null);
  }

  private closeProc(flow: Flow): Promise<void> {
    flow.closing ??= (async () => {
      try {
        await flow.proc?.close({ graceMs: 1000, termMs: 1000 });
      } catch (err) {
        this.opts.log.warn({ err: errorText(err) }, "could not close the MCP sign-in helper");
      }
    })();
    return flow.closing;
  }
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}
