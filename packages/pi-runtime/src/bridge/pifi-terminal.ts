/**
 * PiFi terminal extension, loaded with `-e` into an interactive Pi that runs inside a
 * PiFi terminal holder (a pty). It is the control channel the host uses instead of
 * `pi --mode rpc`: it answers the same JSONL commands (`prompt`, `steer`, `follow_up`, `abort`,
 * `get_state`, ...), forwards session events in RPC shape, and lets remote clients answer extension
 * dialogs while they are also shown in the terminal (whichever answer comes first wins).
 *
 * It connects to the holder's socket named by `PIFI_CONTROL_SOCKET`, imports only Node
 * built-ins and its sibling modules, and never throws: without the variable it does nothing.
 *
 * Dialogs: every extension's `ctx.ui` is the same object, so replacing `select`, `confirm`,
 * `input` and `editor` on it routes all dialogs through the race below. When that object cannot be
 * patched, `remoteDialogs` is false and the host tells remote clients to answer in the terminal.
 *
 * Other extensions that draw a custom terminal dialog can also ask the same question as a
 * web-only dialog through `pifi.remote-ui.v1` on `pi.events`; the first answer wins. Once a host
 * has sent `enable_portable_ui`, that service also offers `present`, a typed dialog. Answers to
 * every dialog are acknowledged (`answer_ui`) and can be looked up again (`answer_status`).
 *
 * Launched mode: in a holder `pifi run` started (`PIFI_LAUNCH=terminal`), the extension writes the
 * meta beside the holder's socket (`enroll.ts`) so the host agent adopts the holder, and installs
 * no policy hooks: the session keeps local tool permissions.
 */
import { randomUUID } from "node:crypto";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAgentChannel } from "./agent-channel.js";
import { registerAgentTools } from "./agent-tools.js";
import { registerCoordinationRenderers } from "./coordination-renderer.js";
import { type EnrollMeta, metaPath } from "./enroll.js";
import { freshBridgeCopy, tryBridgeFingerprint } from "./fingerprint.js";
import { holdsRelay } from "./holds.js";
import { launchEnv } from "./launch-env.js";
import { LineSplitter } from "./lines.js";
import { mcpStateReporter } from "./mcp-state.js";
import { createMessageDelivery } from "./message-delivery.js";
import { modelInfo } from "./pi-model.js";
import { pluginStateRelay } from "./plugin-state.js";
import { installPolicyHooks } from "./policy.js";
import { createReloadReadiness } from "./reload-readiness.js";
import { resourceSnapshot } from "./resource-snapshot.js";
import { FOCUS_IN, FOCUS_OFF, FOCUS_ON, FOCUS_OUT, terminalEvidence } from "./terminal-evidence.js";

const PATCHED = Symbol.for("pifi.terminal");
const ENTRIES_PATCHED = Symbol.for("pifi.terminal.entriesPatched");
const WRAPPED = Symbol.for("pifi.terminal.wrapped");
const REMOTE_UI_CHANNEL = "pifi.remote-ui.v1";
/** Set while one copy of this extension is active in the process (a global shim plus `-e`). */
const LOADED = Symbol.for("pifi.terminal.loaded");

type Json = Record<string, unknown>;
type Body = { value?: string; confirmed?: boolean; cancelled?: boolean };

interface Pending {
  request: Json;
  onRemote(body: Body): void;
  /** A portable dialog (`present`): takes the typed answer. */
  onPortable?(answer: Answer): void;
  /** A device sign-in's private code; never part of `request`. */
  devicePrompt?(): unknown;
}

/** Local structural copy of the protocol's `InteractionResponse` (this module stays import-safe). */
type Answer =
  | { kind: "form"; values: Json }
  | { kind: "confirm"; confirmed: boolean }
  | { kind: "action"; actionId: string }
  | { kind: "cancel" };

type Winner = "terminal" | "pi" | "host";

/** A dialog open in the terminal. */
interface Shown {
  /** An editor answered remotely: closed with Esc once it is the visible dialog. */
  answered?: boolean;
  /** Set while its Esc is on the way: called once it closed. */
  release?: () => void;
}

/** How long an Esc may take to close an editor (an external editor in front of it takes the key). */
const DISMISS_MS = 5000;

const DISPOSITIONS = 128;

const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Insert into a map that keeps only its newest entries. */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > DISPOSITIONS) map.delete(map.keys().next().value as string);
}

/** A typed answer of the shape a portable dialog takes; the host validates it against the dialog. */
function typedAnswer(raw: unknown): Answer | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "cancel") return { kind: "cancel" };
  if (raw.kind === "confirm" && typeof raw.confirmed === "boolean")
    return { kind: "confirm", confirmed: raw.confirmed };
  if (raw.kind === "action" && typeof raw.actionId === "string")
    return { kind: "action", actionId: raw.actionId };
  if (raw.kind === "form" && isRecord(raw.values)) return { kind: "form", values: raw.values };
  return null;
}

/** A standard dialog's answer body, or null when it does not fit the dialog's method. */
function dialogBody(method: unknown, raw: unknown): Body | null {
  if (!isRecord(raw)) return null;
  if (raw.cancelled === true) return { cancelled: true };
  if (method === "confirm")
    return typeof raw.confirmed === "boolean" ? { confirmed: raw.confirmed } : null;
  return typeof raw.value === "string" ? { value: raw.value } : null;
}

/** The private sign-in code, bounded; null when absent, malformed or expired. */
function devicePromptOf(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const { verificationUri, userCode, expiresAt } = raw;
  if (
    typeof verificationUri !== "string" ||
    verificationUri.length > 2048 ||
    typeof userCode !== "string" ||
    !userCode ||
    userCode.length > 128 ||
    typeof expiresAt !== "string" ||
    !(Date.parse(expiresAt) > Date.now())
  )
    return null;
  try {
    const url = new URL(verificationUri);
    if (url.protocol !== "https:" || url.username || url.password) return null;
  } catch {
    return null;
  }
  return { verificationUri, userCode, expiresAt };
}

function messageText(message: any): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c: any) => c?.type === "text" && typeof c.text === "string")
    .map((c: any) => c.text)
    .join("\n");
}

/** Pi's `toJsonEvent` for `message_update` (`dist/modes/json-event.js`). */
export function jsonMessageUpdate(event: any): Json {
  const aev = event?.assistantMessageEvent ?? {};
  let out: Json;
  if (aev.type === "toolcall_start") {
    const { partial, ...rest } = aev;
    const call = partial?.content?.[aev.contentIndex];
    out = { ...rest, id: call?.id, toolName: call?.name };
  } else if (aev && typeof aev === "object" && "partial" in aev) {
    const { partial: _p, ...rest } = aev;
    out = rest;
  } else {
    out = aev;
  }
  return { type: "message_update", usage: event?.message?.usage, assistantMessageEvent: out };
}

function addUsage(totals: { tokens: number; cost: number }, usage: any): void {
  if (!usage || typeof usage !== "object") return;
  if (typeof usage.totalTokens === "number") totals.tokens += usage.totalTokens;
  if (typeof usage.cost?.total === "number") totals.cost += usage.cost.total;
}

/** Token and cost totals over session entries, like Pi's `getSessionStats()`. */
export function sessionTotals(entries: any[]): { tokens: number; cost: number } {
  const totals = { tokens: 0, cost: 0 };
  for (const e of entries) {
    if (e?.type === "usage") addUsage(totals, e.usage);
    else if ((e?.type === "branch_summary" || e?.type === "compaction") && e.usage) {
      addUsage(totals, e.usage);
    } else if (e?.type === "message") {
      const m = e.message;
      if (m?.role === "assistant" || m?.role === "toolResult") addUsage(totals, m.usage);
    }
  }
  return totals;
}

/** Whether this module is the copy at `path` (symlinks resolved); unknown counts as yes. */
function isCopy(path: string | undefined): boolean {
  if (!path) return true;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path);
  } catch {
    return true;
  }
}

/** Fingerprint of the code this Pi loaded (fingerprint.ts), read once as it loads. */
const FINGERPRINT = (() => {
  try {
    return tryBridgeFingerprint(fileURLToPath(import.meta.url));
  } catch {
    return null;
  }
})();

/** The terminal draft across a PiFi-requested reload (the bridge itself is reloaded). */
const RELOAD_DRAFT = Symbol.for("pifi.terminal.reloadDraft");

function restoreReloadDraft(c: any): void {
  const g = globalThis as Record<symbol, unknown>;
  const draft = g[RELOAD_DRAFT];
  delete g[RELOAD_DRAFT];
  if (typeof draft !== "string") return;
  // After the reload has put its editor back; never over text typed meanwhile.
  setTimeout(() => {
    try {
      if (!c.ui?.getEditorText?.()) c.ui?.setEditorText?.(draft);
    } catch {
      // a stale context: the draft is lost, as before
    }
  }, 0);
}

/**
 * A copy of the current build when it differs from the code this module loaded (a deploy since
 * Pi started, then /reload), else null; a build that cannot be read counts as none.
 */
function freshCopy(): string | null {
  if (FINGERPRINT === null) return null;
  try {
    return freshBridgeCopy(fileURLToPath(import.meta.url), FINGERPRINT);
  } catch {
    return null;
  }
}

/**
 * `opts.fresh`: called by an older copy of this module that handed over to this one.
 * `opts.stale`: the current build could not be loaded, so this older copy runs after all.
 */
export default function pifiTerminal(
  pi: any,
  opts?: { fresh?: boolean; stale?: boolean },
): void | Promise<void> {
  const g = globalThis as any;
  if (g[LOADED]) return;
  const env = launchEnv();
  const socketPath = env.PIFI_CONTROL_SOCKET;
  // Outside a PiFi holder it does nothing at all (a Pi started without `pifi run`).
  if (!socketPath) return;
  // Inside a holder, only the copy the holder loaded with -e runs (or the fresh copy it hands to).
  if (!opts?.fresh && !isCopy(env.PIFI_TERMINAL_EXTENSION)) return;
  // What this Pi runs (its shell tool, subagents) is inside a PiFi session: `pifi run` there runs
  // plain Pi, so an agent cannot start a session of its own that looks started by hand. Not a
  // launchEnv name: those are taken from process.env, and this one must stay in it.
  process.env.PIFI_INSIDE_SESSION = "1";
  // Node keeps the module Pi first loaded, so a reload hands over to the current build.
  const fresh = opts?.fresh || opts?.stale ? null : freshCopy();
  if (fresh) {
    return import(pathToFileURL(fresh).href).then(
      (mod) =>
        typeof mod.default === "function"
          ? mod.default(pi, { fresh: true })
          : pifiTerminal(pi, { stale: true }),
      () => pifiTerminal(pi, { stale: true }),
    );
  }
  g[LOADED] = true;
  registerCoordinationRenderers(pi);
  /** A SIGHUP/SIGTERM that started Pi's shutdown: the terminal went away, not a quit. */
  let shutdownSignal: string | null = null;
  const onSignal = (sig: NodeJS.Signals): void => {
    shutdownSignal ??= sig;
    // Never be the listener that keeps a signal from ending the process.
    if (process.listenerCount(sig) === 1) {
      process.off(sig, onSignal);
      process.kill(process.pid, sig);
    }
  };
  for (const sig of ["SIGHUP", "SIGTERM"] as const) process.on(sig, onSignal);
  /** In a holder started from a terminal with `pifi run`: the host adopts it by its meta file. */
  const launched = env.PIFI_LAUNCH === "terminal";
  /** A session start that switched a held Pi to another conversation. */
  const switchedTo = (reason: unknown): boolean =>
    reason === "new" || reason === "resume" || reason === "fork";

  let ctx: any = null;
  let completer: any = null;
  // Work that needs a command context (reload, plugin web views) runs inside a hidden command.
  const internal = new Map<string, (c: any) => Promise<void> | void>();
  const runInternal = (fn: (c: any) => Promise<void> | void): void => {
    const token = randomUUID();
    internal.set(token, fn);
    // Without expandPromptTemplates Pi sends the text to the model instead of running the command.
    pi.sendUserMessage(`/pifi-internal ${token}`, { expandPromptTemplates: true });
  };
  let internalRegistered = false;
  try {
    pi.registerCommand?.("pifi-internal", {
      description: "Used by PiFi's web app",
      handler: async (args: string, c: any) => {
        const key = String(args ?? "").trim();
        const run = internal.get(key);
        internal.delete(key);
        await run?.(c);
      },
    });
    internalRegistered = typeof pi.registerCommand === "function";
  } catch {
    // an older Pi: no web views or reload
  }
  let remoteDialogs = false;
  let entryCount = 0;
  const pending = new Map<string, Pending>();
  /** Who settled each recent dialog, and each recent answer attempt's outcome (never values). */
  const winners = new Map<string, Winner>();
  const dispositions = new Map<string, { status: "accepted" | "closed"; by?: Winner }>();
  /** The attachment whose host enabled portable dialogs; -1 while none has. */
  let portableAttachment = -1;
  /** The id of the assistant message being streamed, so a re-attached host keeps item ids. */
  let messageId: string | null = null;
  const early: any[] = [];
  const queue = { steering: [] as string[], followUp: [] as string[] };
  let socket: Socket | null = null;
  let remoteBacked = 0;
  let nativeDialogs = 0;
  let compacting = false;
  let attachment = 0;
  const readiness = createReloadReadiness(pi.events);
  let toolPolicy = false;
  let snapshotRegistered = false;
  const channel = createAgentChannel({
    send: (record) => {
      try {
        if (!socket || socket.destroyed || socket.connecting) return false;
        socket.write(`${JSON.stringify(record)}\n`);
        return true;
      } catch {
        return false;
      }
    },
    getContext: () => ctx,
    appendEntry: (customType, data) => pi.appendEntry(customType, data),
    mode: "terminal",
    getCapabilities: () => ({
      agentTools: true,
      messageDelivery: true,
      editorDraftGuard: (() => {
        try {
          return typeof ctx?.ui?.getEditorText?.() === "string";
        } catch {
          return false;
        }
      })(),
      toolPolicy,
      resourceSnapshot: snapshotRegistered,
      // A reload loads the current build (freshFactory), so it picks up PiFi updates.
      freshReload: true,
    }),
    policyRequired: env.PIFI_POLICY_REQUIRED === "1",
  });
  const removeSnapshot = channel.registerCommand("resources.snapshot", () => {
    if (!ctx) throw new Error("Session is not ready");
    return resourceSnapshot(pi, ctx, nativeDialogs + pending.size);
  });
  snapshotRegistered = true;
  // A Pi the user started with `pifi run` gets the agent tools and messages, but no policy hooks:
  // they would block its tools whenever the coordinator is unreachable (docs/policies.md).
  toolPolicy = launched ? false : installPolicyHooks(pi, channel);
  registerAgentTools(pi, channel);
  const delivery = createMessageDelivery(pi, {
    channel,
    getContext: () => ctx,
    isDialogOpen: () => nativeDialogs > 0 || pending.size > 0,
    mode: "terminal",
  });
  const send = (obj: unknown): void => {
    try {
      if (!socket || socket.destroyed) return;
      socket.write(`${JSON.stringify(obj)}\n`);
    } catch {
      // never throw into Pi
    }
  };

  // Terminal focus and input activity for the Time page. Only counts and times leave this process.
  const evidence = terminalEvidence({ send });
  let evidenceOn = false;
  let offTerminalInput: (() => void) | null = null;
  const writeTty = (data: string) => {
    try {
      if (process.stdout.isTTY) process.stdout.write(data);
    } catch {
      // the terminal is gone
    }
  };
  const startEvidence = (c: any) => {
    if (process.stdin.isTTY !== true) return;
    if (!evidenceOn) {
      evidenceOn = true;
      process.stdin.on("data", evidence.onData);
    }
    writeTty(FOCUS_ON);
    try {
      offTerminalInput?.();
      // Focus reports are bytes for us, not keystrokes for the editor: take only those two.
      offTerminalInput =
        c?.ui?.onTerminalInput?.((d: string) => {
          if (d === FOCUS_IN || d === FOCUS_OUT) return { consume: true };
          readiness.noteInput();
          return undefined;
        }) ?? null;
    } catch {
      offTerminalInput = null;
    }
  };
  const stopEvidence = () => {
    evidence.stop();
    if (evidenceOn) {
      evidenceOn = false;
      process.stdin.off("data", evidence.onData);
      writeTty(FOCUS_OFF);
    }
    try {
      offTerminalInput?.();
    } catch {
      // ignore
    }
    offTerminalInput = null;
  };

  const stateRelay = pluginStateRelay(pi.events, (frame) => {
    send(frame);
    return true;
  });
  const holds = holdsRelay(pi.events, (frame) => {
    send(frame);
    return true;
  });
  const mcp = mcpStateReporter(
    pi,
    () => ctx,
    (frame) => {
      send(frame);
      return true;
    },
  );
  const sendModelState = () =>
    send({
      type: "model_state",
      model: modelInfo(ctx?.model),
      thinkingLevel: ctx?.thinkingLevel ?? pi.getThinkingLevel?.() ?? null,
      scoped: (ctx?.scopedModels ?? [])
        .map((s: any) =>
          s?.model?.provider && s?.model?.id ? `${s.model.provider}/${s.model.id}` : null,
        )
        .filter(Boolean),
    });

  const sendQueue = () => send({ type: "queue_update", ...queue });

  const sendLeaf = () => {
    try {
      send({ type: "leaf", leafId: ctx?.sessionManager?.getLeafId?.() ?? null });
    } catch {
      // never throw into Pi
    }
  };

  const supportsReloadInspection = (c: any): boolean => {
    try {
      return (
        typeof c?.isIdle?.() === "boolean" &&
        typeof c?.hasPendingMessages?.() === "boolean" &&
        typeof c?.ui?.getEditorText?.() === "string"
      );
    } catch {
      return false;
    }
  };

  /** Announce this session (and whether dialogs are remote-backed) to the host. */
  const hello = (): void => {
    if (!ctx) return;
    try {
      send({
        type: "extension_hello",
        runtimeId: channel.runtimeId,
        pid: process.pid,
        remoteDialogs,
        fingerprint: FINGERPRINT,
        ...(internalRegistered && FINGERPRINT && offTerminalInput && supportsReloadInspection(ctx)
          ? { safeReload: true }
          : {}),
        ...(internalRegistered &&
        typeof ctx.sessionManager?.getEntry === "function" &&
        typeof ctx.ui?.getEditorText === "function"
          ? { treeNavigation: true }
          : {}),
        sessionId: ctx.sessionManager.getSessionId(),
        sessionFile: ctx.sessionManager.getSessionFile() ?? null,
        // A held Pi writes the meta for the session a `/new` switches to (see writeLaunchMeta):
        // the host may then end this session and adopt the next as a session of its own.
        switchMeta: true,
        portableUi: 1,
      });
    } catch {
      // never throw into Pi
    }
  };

  const flushEntries = () => {
    try {
      const entries = ctx?.sessionManager?.getEntries?.() ?? [];
      for (const entry of entries.slice(entryCount)) send({ type: "entry_appended", entry });
      entryCount = entries.length;
    } catch {
      // ignore
    }
  };

  // ---- dialogs ----

  /** Marks a request whose answer is acknowledged (`answer_ui`). */
  const acked = (): Json => ({ ack: 1, runtimeId: channel.runtimeId });

  /** The dialog closed here, not through a remote answer. */
  const closed = (id: string, by: "terminal" | "pi"): void => {
    remember(winners, id, by);
    send({ type: "extension_ui_closed", id, by });
  };

  /** Take a pending request once, for a remote answer. */
  const take = (id: string): void => {
    remember(winners, id, "host");
    pending.delete(id);
  };

  const parseBody = (method: string, body: Body): unknown => {
    if (method === "confirm") return body.cancelled ? false : body.confirmed === true;
    return body.cancelled ? undefined : body.value;
  };

  /**
   * `opts.initial` of a select (a PiFi extension of Pi's dialog options): the option the web app
   * preselects, so an extension can keep its options in their natural order.
   */
  const initialOf = (options: unknown, opts: any): Json => {
    const initial = opts?.initial;
    return typeof initial === "string" && Array.isArray(options) && options.includes(initial)
      ? { initial }
      : {};
  };

  /** The dialogs open in the terminal, the visible one last (Pi stacks them the same way). */
  const shown: Shown[] = [];
  /** Settles once the Esc on its way has closed its editor. No dialog opens before that. */
  let dismissing: Promise<void> | null = null;

  /**
   * Close the visible dialog with Esc if it is an editor answered remotely: Pi's editor takes no
   * abort signal. The key travels through the holder's pty and goes to whatever has focus when it
   * arrives, so it is sent only for the visible dialog, one at a time.
   */
  const dismissTop = (): void => {
    const top = shown.at(-1);
    if (dismissing || !top?.answered) return;
    dismissing = new Promise((resolve) => {
      const release = () => {
        clearTimeout(timer);
        top.release = undefined;
        dismissing = null;
        resolve();
      };
      const timer = setTimeout(release, DISMISS_MS);
      timer.unref?.();
      top.release = release;
    });
    send({ type: "holder_keys", data: "\u001b" });
  };

  /** Open a dialog in the terminal, never while an Esc meant for another one is on its way. */
  const show = async (open: () => unknown, dialog: Shown = {}): Promise<unknown> => {
    while (dismissing) await dismissing;
    if (dialog.answered) return undefined; // answered remotely before it could open
    shown.push(dialog);
    try {
      return await open();
    } finally {
      shown.splice(shown.indexOf(dialog), 1);
      dialog.release?.();
      dismissTop();
    }
  };

  const race = (
    ui: any,
    method: "select" | "confirm" | "input",
    orig: (...args: any[]) => Promise<unknown>,
    title: string,
    second: unknown,
    opts: any,
  ): Promise<unknown> => {
    if (opts?.signal?.aborted) return orig.call(ui, title, second, opts);
    const id = randomUUID();
    const ac = new AbortController();
    const signals = [ac.signal, opts?.signal].filter(Boolean) as AbortSignal[];
    const signal = signals.length > 1 ? AbortSignal.any(signals) : ac.signal;
    const extra =
      method === "select"
        ? { options: second, ...initialOf(second, opts) }
        : method === "confirm"
          ? { message: second }
          : { placeholder: second };
    const request: Json = {
      type: "extension_ui_request",
      id,
      method,
      title,
      ...extra,
      ...(opts?.timeout ? { timeout: opts.timeout } : {}),
      ...acked(),
    };
    return new Promise((resolve) => {
      let done = false;
      const finish = (value: unknown) => {
        if (done) return;
        done = true;
        pending.delete(id);
        resolve(value);
      };
      pending.set(id, {
        request,
        onRemote: (body) => {
          const value = parseBody(method, body);
          ac.abort();
          finish(value);
        },
      });
      send(request);
      Promise.resolve()
        .then(() => show(() => orig.call(ui, title, second, { ...(opts ?? {}), signal })))
        .then(
          (value) => {
            if (ac.signal.aborted) return;
            closed(id, opts?.signal?.aborted ? "pi" : "terminal");
            finish(value);
          },
          () => {
            if (ac.signal.aborted) return;
            closed(id, "terminal");
            finish(method === "confirm" ? false : undefined);
          },
        );
    });
  };

  const raceEditor = (
    ui: any,
    orig: (...args: any[]) => Promise<unknown>,
    title: string,
    prefill: unknown,
  ): Promise<unknown> => {
    const id = randomUUID();
    const request: Json = {
      type: "extension_ui_request",
      id,
      method: "editor",
      title,
      ...(prefill !== undefined ? { prefill } : {}),
      ...acked(),
    };
    return new Promise((resolve) => {
      let done = false;
      let remote = false;
      const dialog: Shown = {};
      const finish = (value: unknown) => {
        if (done) return;
        done = true;
        pending.delete(id);
        resolve(value);
      };
      pending.set(id, {
        request,
        onRemote: (body) => {
          remote = true;
          dialog.answered = true;
          const value = parseBody("editor", body);
          dismissTop();
          // The caller may open its next dialog as soon as it has the answer, so it gets it once
          // this editor closed. One under another dialog closes later, when it is visible again.
          if (dialog.release && dismissing) void dismissing.then(() => finish(value));
          else finish(value);
        },
      });
      send(request);
      Promise.resolve()
        .then(() => show(() => orig.call(ui, title, prefill), dialog))
        .then(
          (value) => {
            if (remote) return;
            closed(id, "terminal");
            finish(value);
          },
          () => {
            if (remote) return;
            closed(id, "terminal");
            finish(undefined);
          },
        );
    });
  };

  /** A request shown only to remote clients, until answered or aborted. */
  const remoteWait = <T>(
    id: string,
    request: Json,
    signal: AbortSignal | undefined,
    aborted: T,
    entry: (finish: (value: T) => void) => Omit<Pending, "request">,
  ): Promise<T> => {
    if (signal?.aborted) return Promise.resolve(aborted);
    // Entries describing this dialog must reach the host before its request.
    flushEntries();
    return new Promise((resolve) => {
      let done = false;
      const onAbort = () => {
        closed(id, signal?.reason === "pi" ? "pi" : "terminal");
        finish(aborted);
      };
      const finish = (value: T) => {
        if (done) return;
        done = true;
        remoteBacked--;
        pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      remoteBacked++;
      pending.set(id, { request, ...entry(finish) });
      signal?.addEventListener("abort", onAbort, { once: true });
      send(request);
    });
  };

  /** A dialog shown only to remote clients (the caller shows its own in the terminal). */
  const remoteOnly = (
    method: "select" | "confirm" | "input" | "editor",
    title: string,
    fields: Json,
    signal?: AbortSignal,
  ): Promise<any> => {
    const id = randomUUID();
    const request: Json = {
      type: "extension_ui_request",
      id,
      method,
      title,
      ...fields,
      ...acked(),
    };
    const dflt = method === "confirm" ? false : undefined;
    return remoteWait<unknown>(id, request, signal, dflt, (finish) => ({
      onRemote: (body) => finish(parseBody(method, body)),
    }));
  };

  /** A typed dialog (`pifi.remote-ui.v1` `present`); rejects when it cannot be serialized. */
  const present = (
    spec: unknown,
    opts?: { signal?: AbortSignal; getDevicePrompt?: () => unknown },
  ): Promise<Answer> => {
    const id = randomUUID();
    const request: Json = { type: "portable_ui_request", id, portable: spec, ...acked() };
    try {
      if (!isRecord(spec)) throw new Error("A portable dialog must be an object");
      JSON.stringify(request);
    } catch (e) {
      return Promise.reject(e);
    }
    return remoteWait<Answer>(id, request, opts?.signal, { kind: "cancel" }, (finish) => ({
      onRemote: (body) => {
        if (body.cancelled) finish({ kind: "cancel" });
      },
      onPortable: finish,
      ...(typeof opts?.getDevicePrompt === "function"
        ? { devicePrompt: opts.getDevicePrompt }
        : {}),
    }));
  };

  const remoteUi = {
    select: (title: string, options: string[], opts?: { signal?: AbortSignal; initial?: string }) =>
      remoteOnly("select", title, { options, ...initialOf(options, opts) }, opts?.signal),
    confirm: (title: string, message: string, opts?: { signal?: AbortSignal }) =>
      remoteOnly("confirm", title, { message }, opts?.signal),
    input: (title: string, placeholder?: string, opts?: { signal?: AbortSignal }) =>
      remoteOnly("input", title, placeholder !== undefined ? { placeholder } : {}, opts?.signal),
    editor: (title: string, prefill?: string, opts?: { signal?: AbortSignal }) =>
      remoteOnly("editor", title, prefill !== undefined ? { prefill } : {}, opts?.signal),
  };

  const portableEnabled = (): boolean =>
    portableAttachment === attachment && !!socket && !socket.destroyed;

  const fire = (method: string, fields: Json) =>
    send({ type: "extension_ui_request", id: randomUUID(), method, ...fields });

  const patchUi = (c: any): void => {
    try {
      const ui = c.ui;
      if (!ui || typeof ui !== "object") {
        remoteDialogs = false;
        return;
      }
      if (ui[PATCHED]) {
        remoteDialogs = c.ui.select === ui.select && ui.select?.[WRAPPED] === true;
        return;
      }
      const wrap = (fn: (...args: any[]) => unknown) => {
        (fn as any)[WRAPPED] = true;
        return fn;
      };
      for (const method of ["select", "confirm", "input"] as const) {
        const orig = ui[method];
        if (typeof orig !== "function") continue;
        ui[method] = wrap((title: string, second: unknown, opts: any) =>
          race(ui, method, orig, title, second, opts),
        );
      }
      const origEditor = ui.editor;
      if (typeof origEditor === "function") {
        ui.editor = wrap((title: string, prefill: unknown) =>
          raceEditor(ui, origEditor, title, prefill),
        );
      }
      const origCustom = ui.custom;
      if (typeof origCustom === "function") {
        // Not remote: only tracked, since it takes the keys of an editor under it.
        ui.custom = (factory: unknown, options?: any) =>
          options?.overlay && options.overlayOptions?.nonCapturing
            ? origCustom.call(ui, factory, options)
            : show(() => origCustom.call(ui, factory, options));
      }
      const origNotify = ui.notify;
      if (typeof origNotify === "function") {
        ui.notify = (message: string, type?: string) => {
          const r = origNotify.call(ui, message, type);
          fire("notify", { message, notifyType: type });
          return r;
        };
      }
      const origStatus = ui.setStatus;
      if (typeof origStatus === "function") {
        ui.setStatus = (key: string, text: string | undefined) => {
          const r = origStatus.call(ui, key, text);
          fire("setStatus", { statusKey: key, statusText: text });
          return r;
        };
      }
      const origWidget = ui.setWidget;
      if (typeof origWidget === "function") {
        ui.setWidget = (key: string, content: unknown, options?: any) => {
          const r = origWidget.call(ui, key, content, options);
          if (content === undefined || Array.isArray(content)) {
            fire("setWidget", {
              widgetKey: key,
              widgetLines: content,
              widgetPlacement: options?.placement,
            });
          }
          return r;
        };
      }
      const origTitle = ui.setTitle;
      if (typeof origTitle === "function") {
        ui.setTitle = (title: string) => {
          const r = origTitle.call(ui, title);
          fire("setTitle", { title });
          return r;
        };
      }
      Object.defineProperty(ui, PATCHED, { value: true });
      remoteDialogs = c.ui.select === ui.select && ui.select?.[WRAPPED] === true;
    } catch {
      remoteDialogs = false;
    }
  };

  // ---- commands ----

  const content = (message: string, images: any): unknown => {
    if (!Array.isArray(images) || images.length === 0) return message;
    return [
      { type: "text", text: message },
      ...images.map((i: any) => ({ type: "image", data: i.data, mimeType: i.mimeType })),
    ];
  };

  const respond = (id: unknown, command: string, data?: unknown, error?: string) => {
    if (error !== undefined) send({ type: "response", id, command, success: false, error });
    else if (data === undefined) send({ type: "response", id, command, success: true });
    else send({ type: "response", id, command, success: true, data });
  };

  const handleControl = (cmd: any): void => {
    const id = cmd.id;
    const type = String(cmd.type);
    // Never queued: they belong to the attachment that sent them.
    if (!ctx) {
      respond(id, type, undefined, "Session is not ready");
      return;
    }
    const current = cmd.runtimeId === channel.runtimeId;
    const requestId = String(cmd.requestId ?? "");
    const key = JSON.stringify([cmd.runtimeId, requestId, cmd.attemptId]);
    switch (type) {
      case "enable_portable_ui":
        if (!current) {
          respond(id, type, undefined, "Stale runtime");
          return;
        }
        portableAttachment = attachment;
        respond(id, type);
        return;
      case "read_device_prompt": {
        const entry = current ? pending.get(requestId) : undefined;
        let prompt: Json | null = null;
        try {
          prompt = devicePromptOf(entry?.devicePrompt?.());
        } catch {
          // a failing producer shows no code
        }
        respond(id, type, { prompt });
        return;
      }
      case "answer_status": {
        const known = dispositions.get(key);
        if (known) {
          respond(id, type, known);
          return;
        }
        // A reload forgets what the previous runtime accepted.
        if (!current) {
          respond(id, type, { status: "unknown" });
          return;
        }
        if (pending.has(requestId)) {
          respond(id, type, { status: "pending" });
          return;
        }
        const by = winners.get(requestId);
        respond(id, type, by ? { status: "closed", by } : { status: "unknown" });
        return;
      }
      case "answer_ui": {
        if (typeof cmd.attemptId !== "string" || !cmd.attemptId || !requestId) {
          respond(id, type, undefined, "Invalid answer");
          return;
        }
        const known = dispositions.get(key);
        if (known) {
          respond(id, type, known);
          return;
        }
        const entry = current ? pending.get(requestId) : undefined;
        if (!entry) {
          const outcome = {
            status: "closed" as const,
            by: (current && winners.get(requestId)) || ("pi" as const),
          };
          remember(dispositions, key, outcome);
          respond(id, type, outcome);
          return;
        }
        let deliver: () => void;
        if (entry.onPortable) {
          const answer = typedAnswer(cmd.answer);
          if (!answer) {
            respond(id, type, undefined, "Invalid answer");
            return;
          }
          deliver = () => entry.onPortable?.(answer);
        } else {
          const body = dialogBody(entry.request.method, cmd.answer);
          if (!body) {
            respond(id, type, undefined, "Invalid answer");
            return;
          }
          deliver = () => entry.onRemote(body);
        }
        take(requestId);
        remember(dispositions, key, { status: "accepted" });
        deliver();
        respond(id, type, { status: "accepted" });
        return;
      }
    }
  };

  const handleCommand = (cmd: any): void => {
    const id = cmd.id;
    const type = String(cmd.type);
    if (
      type === "enable_portable_ui" ||
      type === "answer_ui" ||
      type === "answer_status" ||
      type === "read_device_prompt"
    ) {
      try {
        handleControl(cmd);
      } catch (err) {
        respond(id, type, undefined, err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!ctx) {
      // Automatic requests are tied to this attachment and must never be replayed.
      if (type === "reload_if_safe") {
        respond(id, type, undefined, "Session is not ready");
        return;
      }
      // Commands that arrive before the session started run once it has.
      early.push(cmd);
      return;
    }
    try {
      switch (type) {
        case "get_state":
          respond(id, type, {
            sessionId: ctx.sessionManager.getSessionId(),
            sessionFile: ctx.sessionManager.getSessionFile() ?? null,
            sessionName: pi.getSessionName?.() ?? null,
            isStreaming: !ctx.isIdle(),
            model: modelInfo(ctx.model),
            thinkingLevel: ctx.thinkingLevel ?? pi.getThinkingLevel?.() ?? null,
            pendingMessageCount: ctx.hasPendingMessages() ? 1 : 0,
          });
          return;
        case "prompt": {
          const message = String(cmd.message ?? "");
          if (message.startsWith("/")) {
            const name = message.slice(1).split(/\s/)[0];
            const known = (pi.getCommands?.() ?? []).find((c: any) => c.name === name);
            if (known?.source === "extension") {
              const args = message.slice(1 + name.length).trim();
              const probe: any = { version: 1, name, args, probe: true };
              try {
                pi.events?.emit?.("pifi.web-command.v1", probe);
              } catch {
                // no web view
              }
              if (probe.accept === true) {
                runInternal(async (c) => {
                  const req: any = { version: 1, name, args, probe: false, ctx: c };
                  try {
                    pi.events.emit("pifi.web-command.v1", req);
                    const view = await Promise.race([
                      Promise.resolve(req.view),
                      new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 15000)),
                    ]);
                    if (!view) throw new Error(`/${name} returned no view`);
                    respond(id, type, { disposition: "view", view });
                  } catch (e: any) {
                    respond(id, type, undefined, `/${name} failed: ${e?.message ?? e}`);
                  }
                });
                return;
              }
              pi.sendUserMessage(message, { expandPromptTemplates: true });
              respond(id, type, { disposition: "handled" });
              return;
            }
            if (known) {
              if (!ctx.isIdle()) {
                respond(id, type, undefined, "Session is running: choose Steer or Queue follow-up");
                return;
              }
              pi.sendUserMessage(content(message, cmd.images), { expandPromptTemplates: true });
              respond(id, type, { disposition: "started" });
              return;
            }
          }
          if (!ctx.isIdle()) {
            respond(id, type, undefined, "Session is running: choose Steer or Queue follow-up");
            return;
          }
          pi.sendUserMessage(content(message, cmd.images));
          respond(id, type, { disposition: "started" });
          return;
        }
        case "steer":
        case "follow_up": {
          const message = String(cmd.message ?? "");
          const idle = ctx.isIdle();
          pi.sendUserMessage(content(message, cmd.images), {
            deliverAs: type === "steer" ? "steer" : "followUp",
          });
          if (!idle) {
            (type === "steer" ? queue.steering : queue.followUp).push(message);
            sendQueue();
          }
          respond(id, type, { disposition: idle ? "started" : "queued" });
          return;
        }
        case "abort":
          ctx.abort();
          respond(id, type);
          return;
        case "clear_queue":
          respond(id, type, { steering: [], followUp: [] });
          return;
        case "set_session_name": {
          const name = String(cmd.name ?? "").trim();
          if (!name) {
            respond(id, type, undefined, "Session name cannot be empty");
            return;
          }
          pi.setSessionName(name);
          respond(id, type);
          return;
        }
        case "get_session_stats": {
          const totals = sessionTotals(ctx.sessionManager.getEntries());
          respond(id, type, {
            tokens: { total: totals.tokens },
            cost: totals.cost,
            contextUsage: ctx.getContextUsage?.() ?? undefined,
          });
          return;
        }
        case "get_available_models":
          respond(id, type, {
            models: (ctx.modelRegistry?.getAvailable?.() ?? []).map(modelInfo).filter(Boolean),
          });
          return;
        case "get_commands":
          respond(id, type, {
            commands: (pi.getCommands?.() ?? [])
              .filter((c: any) => c.name !== "pifi-internal")
              .map((c: any) => ({
                name: c.name,
                description: c.description ?? null,
                source: c.source,
                sourceInfo: c.sourceInfo ?? null,
              })),
          });
          return;
        case "set_model": {
          const provider = String(cmd.provider ?? "");
          const modelId = String(cmd.modelId ?? "");
          const model = ctx.modelRegistry?.find?.(provider, modelId);
          if (!model) {
            respond(id, type, undefined, `Model not found: ${provider}/${modelId}`);
            return;
          }
          Promise.resolve(pi.setModel(model)).then(
            (ok) => {
              if (ok === false)
                respond(id, type, undefined, `No API key for ${provider}/${modelId}`);
              else respond(id, type, modelInfo(ctx.model));
            },
            (err) => respond(id, type, undefined, err instanceof Error ? err.message : String(err)),
          );
          return;
        }
        case "set_thinking_level":
          pi.setThinkingLevel(String(cmd.level));
          respond(id, type);
          return;
        case "compact":
          if (!ctx.isIdle()) {
            respond(
              id,
              type,
              undefined,
              "Session is running: wait for it to finish before compacting",
            );
            return;
          }
          ctx.compact({
            customInstructions:
              typeof cmd.customInstructions === "string" && cmd.customInstructions
                ? cmd.customInstructions
                : undefined,
            onComplete: () => {},
            onError: () => {},
          });
          respond(id, type, { started: true });
          return;
        case "shutdown":
          respond(id, type);
          setImmediate(() => {
            try {
              ctx.shutdown();
            } catch {
              // ignore
            }
          });
          return;
        case "navigate_tree": {
          const entryId = String(cmd.entryId ?? "");
          if ((cmd.sessionFile ?? null) !== (ctx.sessionManager.getSessionFile() ?? null)) {
            respond(id, type, undefined, "The session changed; reload and try again");
            return;
          }
          if (!ctx.isIdle()) {
            respond(id, type, undefined, "Wait for the current reply to finish");
            return;
          }
          if (pending.size > 0) {
            respond(id, type, undefined, "Answer the open dialog first");
            return;
          }
          const target = ctx.sessionManager.getEntry?.(entryId);
          if (!target) {
            respond(id, type, undefined, "That message is not in this session");
            return;
          }
          const summarize = cmd.summarize === true;
          runInternal(async (c) => {
            try {
              const r = await c.navigateTree(entryId, {
                summarize,
                customInstructions: cmd.instructions || undefined,
              });
              if (r?.cancelled) {
                respond(id, type, undefined, summarize ? "Summary cancelled" : "Rewind cancelled");
                return;
              }
              const editorText =
                target.type === "message" && target.message?.role === "user"
                  ? messageText(target.message)
                  : null;
              respond(id, type, {
                leafId: ctx.sessionManager.getLeafId() ?? null,
                editorText,
                entries: ctx.sessionManager.getBranch(),
              });
            } catch (e: any) {
              respond(id, type, undefined, e?.message ?? String(e));
            }
            flushEntries();
            sendLeaf();
          });
          return;
        }
        case "reload_if_safe": {
          const originalSocket = socket;
          const originalAttachment = attachment;
          const identity = (c: any) => {
            const config = channel.snapshot().configuration;
            return (
              originalSocket &&
              socket === originalSocket &&
              !originalSocket.destroyed &&
              attachment === originalAttachment &&
              config &&
              cmd.runtimeId === channel.runtimeId &&
              cmd.runtimeId === config.runtimeId &&
              cmd.nativeSessionId === config.nativeSessionId &&
              cmd.nativeSessionId === c?.sessionManager?.getSessionId?.() &&
              cmd.bindingId === config.bindingId &&
              typeof cmd.targetFingerprint === "string" &&
              /^[0-9a-f]{16}$/.test(cmd.targetFingerprint) &&
              cmd.targetFingerprint !== FINGERPRINT &&
              FINGERPRINT &&
              internalRegistered &&
              offTerminalInput &&
              supportsReloadInspection(c)
            );
          };
          const ready = (c: any) => {
            try {
              if (
                typeof c?.isIdle !== "function" ||
                typeof c?.hasPendingMessages !== "function" ||
                typeof c?.ui?.getEditorText !== "function" ||
                !c.isIdle() ||
                c.hasPendingMessages() ||
                compacting ||
                readiness.held()
              )
                return false;
              const snapshot = resourceSnapshot(pi, c, nativeDialogs + pending.size);
              return !snapshot.hasEditorDraft && snapshot.pendingDialogs === 0;
            } catch {
              return false;
            }
          };
          if (!identity(ctx)) {
            respond(id, type, undefined, "Stale or unsupported reload identity");
            return;
          }
          if (!ready(ctx)) {
            respond(id, type, { state: "deferred" });
            return;
          }
          runInternal(async (c) => {
            if (!identity(c)) {
              if (socket === originalSocket && attachment === originalAttachment)
                respond(id, type, undefined, "Stale or unsupported reload identity");
              return;
            }
            if (typeof c.reload !== "function") {
              respond(id, type, undefined, "This Pi cannot reload extensions");
              return;
            }
            if (!ready(c)) {
              respond(id, type, { state: "deferred" });
              return;
            }
            const end = readiness.begin();
            respond(id, type, { state: "started" });
            try {
              await c.reload();
            } finally {
              end();
            }
          });
          return;
        }
        case "reload": {
          const guard = (c: any): string | null => {
            if (!c) return "Session is not ready";
            if (readiness.active) return "Pi reload is already in progress";
            if (!c.isIdle() || c.hasPendingMessages?.()) return "Wait for Pi to become idle";
            const snapshot = resourceSnapshot(pi, c, nativeDialogs + pending.size);
            if (snapshot.pendingDialogs > 0) return "Answer the open dialog first";
            return null;
          };
          const error = guard(ctx);
          if (error) {
            respond(id, type, undefined, error);
            return;
          }
          runInternal(async (c) => {
            // Recheck at the actual command boundary, not just when queued by the host.
            const error = guard(c);
            if (error || typeof c.reload !== "function") {
              respond(id, type, undefined, error ?? "This Pi cannot reload extensions");
              return;
            }
            respond(id, type);
            // Reloading can replace the editor (extensions' custom editors are reset), so the
            // terminal draft is carried to the reloaded bridge, which puts it back.
            try {
              const draft = c.ui?.getEditorText?.();
              if (typeof draft === "string" && draft.length > 0)
                (globalThis as Record<symbol, unknown>)[RELOAD_DRAFT] = draft;
            } catch {
              // no draft to carry
            }
            const end = readiness.begin();
            try {
              await c.reload();
            } finally {
              end();
            }
            return;
          });
          return;
        }
        case "complete": {
          const text = String(cmd.text ?? "");
          if (!completer?.getSuggestions || !/^\/\S+ /.test(text) || text.includes("\n")) {
            respond(id, type, { items: [], prefix: "" });
            return;
          }
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 2000);
          Promise.resolve(completer.getSuggestions([text], 0, text.length, { signal: ac.signal }))
            .then((s: any) =>
              respond(id, type, {
                items: (Array.isArray(s?.items) ? s.items : [])
                  .filter((i: any) => typeof i?.value === "string")
                  .slice(0, 50)
                  .map((i: any) => ({
                    value: i.value,
                    label: typeof i.label === "string" ? i.label : i.value,
                    description: typeof i.description === "string" ? i.description : null,
                  })),
                prefix: typeof s?.prefix === "string" ? s.prefix : "",
              }),
            )
            .catch(() => respond(id, type, { items: [], prefix: "" }))
            .finally(() => clearTimeout(timer));
          return;
        }
        default:
          respond(id, type, undefined, `Unknown command: ${type}`);
      }
    } catch (err) {
      respond(id, type, undefined, err instanceof Error ? err.message : String(err));
    }
  };

  /** Tell a (re)attached controller who we are, then re-send the dialogs it has not answered. */
  const announce = (): void => {
    if (ctx) {
      hello();
      sendModelState();
      sendQueue();
      sendLeaf();
    }
    stateRelay.flush();
    holds.flush();
    mcp.flush();
    for (const p of pending.values()) send(p.request);
  };

  const onLine = (line: string): void => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (channel.receive(msg)) return;
    if (msg.type === "extension_ui_response") {
      // Older hosts. A portable dialog only takes a cancel here.
      const entry = pending.get(String(msg.id));
      if (!entry || (entry.onPortable && msg.cancelled !== true)) return;
      remember(winners, String(msg.id), "host");
      entry.onRemote(msg as Body);
      return;
    }
    if (msg.type === "control_detached") {
      portableAttachment = -1;
      return;
    }
    if (msg.type === "control_attached") {
      attachment++;
      // A controller re-attached (host agent restart): it starts from scratch, so announce the
      // session again before re-sending the dialogs it has not answered.
      announce();
      channel.onControlAttached();
      return;
    }
    if (typeof msg.type === "string" && msg.id !== undefined) handleCommand(msg);
  };

  // ---- socket ----

  // The holder listens before it starts Pi, but retry a few times anyway (a slow or restarting holder).
  const CONNECT_ATTEMPTS = 5;
  const CONNECT_RETRY_MS = 200;
  const connect = (path: string, attempt: number): void => {
    let s: Socket;
    try {
      s = createConnection(path);
    } catch {
      socket = null;
      return;
    }
    socket = s;
    let connected = false;
    const lines = new LineSplitter(onLine);
    s.setEncoding("utf8");
    s.on("data", (chunk: string) => lines.push(chunk));
    s.once("connect", () => {
      connected = true;
      if (attempt > 1) announce();
      channel.onConnect();
    });
    s.on("error", () => {
      if (socket === s) {
        portableAttachment = -1;
        channel.onDisconnect();
        socket = null;
      }
    });
    s.on("close", () => {
      if (socket === s) {
        portableAttachment = -1;
        channel.onDisconnect();
        socket = null;
      }
      if (!connected && attempt < CONNECT_ATTEMPTS) {
        setTimeout(() => connect(path, attempt + 1), CONNECT_RETRY_MS).unref();
      }
    });
    s.unref();
    s.write(`${JSON.stringify({ role: "extension" })}\n`);
  };
  connect(socketPath, 1);

  // ---- a held Pi's next session: offer the holder to the host agent ----

  const startedAt = new Date().toISOString();

  /**
   * The meta beside the holder's socket (`EnrollMeta`), so the host agent adopts this
   * holder as a session. A Pi `pifi run` started writes it on every session start; any held Pi
   * writes it for the session a `/new`, `/resume` or `/fork` switches to (the first session of a
   * Pi PiFi started has its record already). Removed when a session shuts down for anything but
   * a reload, before the host hears of it.
   */
  const writeLaunchMeta = (c: any, sessionId: string, sessionFile: string): void => {
    const meta: EnrollMeta = {
      pid: process.pid,
      cwd: c.cwd ?? process.cwd(),
      client: null,
      pane: null,
      sessionId,
      sessionFile,
      startedAt,
    };
    try {
      writeFileSync(metaPath(socketPath), JSON.stringify(meta), { mode: 0o600 });
    } catch {
      // never throw into Pi; the holder still runs, unadopted
    }
  };
  const removeLaunchMeta = (): void => {
    try {
      rmSync(metaPath(socketPath), { force: true });
    } catch {
      // ignore
    }
  };

  try {
    pi.events?.on?.(REMOTE_UI_CHANNEL, (data: unknown) => {
      const r = data as { version?: number; ui?: unknown; provider?: string } | undefined;
      if (r?.version !== 1 || r.ui || !socket) return;
      r.ui = portableEnabled() ? { ...remoteUi, present } : remoteUi;
      r.provider = "pifi";
    });
  } catch {
    // optional service
  }

  // ---- events ----

  const on = (name: string, fn: (event: any, c: any) => void) => {
    try {
      pi.on(name, (event: any, c: any) => {
        try {
          fn(event, c);
        } catch {
          // never throw into Pi
        }
      });
    } catch {
      // ignore
    }
  };

  on("session_start", (event, c) => {
    ctx = c;
    patchUi(c);
    if (event?.reason === "reload") restoreReloadDraft(c);
    completer = null;
    try {
      c.ui?.addAutocompleteProvider?.((current: any) => {
        completer = current;
        return current;
      });
    } catch {
      // RPC or an older Pi: no completions
    }
    startEvidence(c);
    entryCount = c.sessionManager.getEntries().length;
    try {
      const sm = c.sessionManager;
      if (sm && typeof sm.appendCustomEntry === "function" && !sm[ENTRIES_PATCHED]) {
        const origAppend = sm.appendCustomEntry;
        sm.appendCustomEntry = (...args: any[]) => {
          const r = origAppend.apply(sm, args);
          flushEntries();
          return r;
        };
        Object.defineProperty(sm, ENTRIES_PATCHED, { value: true });
      }
    } catch {
      // ignore
    }
    const sessionId = c.sessionManager.getSessionId();
    const sessionFile = c.sessionManager.getSessionFile() ?? null;
    hello();
    sendModelState();
    sendLeaf();
    channel.announce();
    mcp.start();
    if (event?.reason && event.reason !== "startup") {
      send({ type: "pifi_native", sessionId, sessionFile });
    }
    if (sessionFile && (launched || switchedTo(event?.reason)))
      writeLaunchMeta(c, sessionId, sessionFile);
    for (const cmd of early.splice(0)) handleCommand(cmd);
  });

  for (const name of [
    "agent_start",
    "tool_execution_start",
    "tool_execution_update",
    "tool_execution_end",
    "session_info_changed",
  ]) {
    on(name, (event) => send(event));
  }
  /** Events of the streaming assistant message carry its id. */
  const tagged = (event: any, frame: Json): Json =>
    messageId && (event?.message?.role ?? "assistant") === "assistant"
      ? { ...frame, pifiMessageId: messageId }
      : frame;
  on("message_start", (event) => {
    if (event?.message?.role === "assistant") messageId = randomUUID();
    send(tagged(event, event));
  });
  on("message_start", (event) => {
    if (event?.message?.role !== "user") return;
    const text = messageText(event.message);
    for (const list of [queue.steering, queue.followUp]) {
      const i = list.indexOf(text);
      if (i >= 0) {
        list.splice(i, 1);
        sendQueue();
        return;
      }
    }
  });
  on("message_update", (event) => send(tagged(event, jsonMessageUpdate(event))));
  on("message_end", (event) => {
    send(tagged(event, event));
    if (event?.message?.role === "assistant") messageId = null;
    flushEntries();
  });
  on("turn_end", () => {
    flushEntries();
    sendLeaf();
  });
  on("session_tree", () => {
    flushEntries();
    sendLeaf();
  });
  on("agent_settled", (event) => {
    send({ type: "agent_settled", aborted: event?.aborted === true });
    flushEntries();
    sendLeaf();
    if (queue.steering.length > 0 || queue.followUp.length > 0) {
      queue.steering = [];
      queue.followUp = [];
      sendQueue();
    }
  });
  on("session_compact", () => {
    compacting = false;
    send({ type: "compaction_end", result: true });
    flushEntries();
  });
  on("session_compact_failed", (event) => {
    compacting = false;
    send({
      type: "compaction_end",
      result: null,
      aborted: event?.aborted === true,
      errorMessage: event?.errorMessage ?? "unknown error",
    });
  });
  on("model_select", () => sendModelState());
  on("thinking_level_select", () => sendModelState());
  on("session_before_compact", (event) => {
    compacting = true;
    send({ type: "compaction_start", reason: event?.reason ?? "manual" });
  });
  on("ui_prompt_start", (event) => {
    nativeDialogs++;
    send({
      type: "ui_prompt",
      event: event.type,
      kind: event.kind,
      title: event.title ?? null,
      remoteBacked: event.kind === "custom" && remoteBacked > 0,
    });
  });
  on("ui_prompt_end", (event) => {
    nativeDialogs = Math.max(0, nativeDialogs - 1);
    send({ type: "ui_prompt", event: event.type, kind: event.kind, title: event.title ?? null });
  });
  // Pi's terminal restarts can reset the terminal mode: ask for focus reports again after each run.
  on("agent_end", () => {
    if (evidenceOn) writeTty(FOCUS_ON);
  });
  on("session_shutdown", (event) => {
    // Nothing reads a private sign-in code after this.
    for (const p of pending.values()) delete p.devicePrompt;
    readiness.dispose();
    stopEvidence();
    mcp.stop();
    for (const sig of ["SIGHUP", "SIGTERM"] as const) process.off(sig, onSignal);
    // Before the host hears of it: a session switch must never be adopted again by its old meta.
    if (event?.reason !== "reload") removeLaunchMeta();
    send({
      type: "pi_shutdown",
      reason: typeof event?.reason === "string" ? event.reason : null,
      signal: shutdownSignal,
    });
    snapshotRegistered = false;
    removeSnapshot();
    delivery.close();
    channel.close();
    delete g[LOADED];
  });
  on("input", (event) => {
    if (event?.source !== "interactive") return;
    channel.noteHumanInput();
    if (!event.streamingBehavior) return;
    (event.streamingBehavior === "steer" ? queue.steering : queue.followUp).push(
      String(event.text ?? ""),
    );
    sendQueue();
  });
}
