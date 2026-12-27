import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLOCKED_KINDS,
  type BlockedKind,
  clipText,
  PROGRAM_STATES,
  type ProgramState,
  type ProgramStatus,
} from "@pifi/protocol/program-status";
import { tryBridgeFingerprint } from "./bridge/fingerprint.js";
import {
  type BridgeAgentResult,
  type BridgeFeatures,
  type BridgeMethod,
  type BridgeRequestOptions,
  BridgeRequests,
  parseBridgeRecord,
  parseEvidence,
  parseMcpState,
  parsePluginState,
  validateAgentResult,
} from "./bridge-wire.js";
import { childEnv } from "./host-env.js";
import { JsonlReader, writeJsonl } from "./jsonl.js";
import {
  type PiExit,
  PiRpcError,
  type PiShutdown,
  START_CANCELED,
  screenTail,
  shortSocketPath,
} from "./rpc-process.js";
import { probePty } from "./terminal/spawn-helper.js";
import type { PiTransport } from "./transport.js";
import type { BridgeEvent, PiDialogRequest, PiUiRequest, PiUiResponseBody } from "./types.js";

function resolveDist(rel: string): string {
  const sibling = fileURLToPath(new URL(`./${rel}`, import.meta.url));
  if (existsSync(sibling)) return sibling;
  // Running from src/ (tests): use the compiled copy.
  return fileURLToPath(new URL(`../dist/${rel}`, import.meta.url));
}

/** Absolute path of the compiled terminal holder script. */
export function holderScriptPath(): string {
  return resolveDist("terminal/holder.js");
}

/** Absolute path of the compiled PiFi terminal extension loaded into interactive Pi. */
export function terminalExtensionPath(): string {
  return resolveDist("bridge/pifi-terminal.js");
}

/**
 * Fingerprint of the terminal extension this build would load into a new Pi, or null when it
 * cannot be read. Read each time: a deploy may rebuild it while the agent runs.
 */
export function currentTerminalFingerprint(): string | null {
  return tryBridgeFingerprint(terminalExtensionPath());
}

/**
 * Whether a terminal Pi runs an older PiFi extension than this build: its reported fingerprint
 * differs (an extension too old to report one counts as older). Unknown when this build's own
 * fingerprint cannot be read, which counts as current.
 */
export function isStaleConnector(reported: string | null, current: string | null): boolean {
  return current !== null && reported !== current;
}

let terminalProbed = false;

/**
 * Whether this machine can run terminal sessions: the holder is built and node-pty really starts
 * a pseudo-terminal (probed once per process; a failure is probed again, since it can be fixed
 * while the agent runs).
 */
export function terminalSupport(): { ok: true } | { ok: false; reason: string } {
  const holder = holderScriptPath();
  if (!existsSync(holder)) return { ok: false, reason: `Terminal holder not built: ${holder}` };
  if (terminalProbed) return { ok: true };
  const reason = probePty(createRequire(import.meta.url));
  if (reason) return { ok: false, reason };
  terminalProbed = true;
  return { ok: true };
}

export interface PiTerminalStartOptions {
  piBin?: string;
  cwd: string;
  /** Pi arguments (without `-e <terminal extension>`, which is appended). */
  args: string[];
  env?: Record<string, string | undefined>;
  runtimeDir?: string;
  /** Holder log (default `<socket dir>/<socket name>.log`). */
  logPath?: string;
  cols?: number;
  rows?: number;
  /** Abort to stop waiting for the holder: it is killed and the start rejects. */
  signal?: AbortSignal;
  /** Observe the exact holder process immediately after spawn. */
  onHolderSpawn?: (child: ChildProcess, socketPath: string) => void;
  /** `terminal`: Pi was started from a terminal (`pifi run`), or is started again as it was. */
  launch?: "terminal";
}

interface PendingRequest {
  command: string;
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

function connectOnce(path: string, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    const timer = setTimeout(() => {
      s.destroy();
      reject(Object.assign(new Error("connect timeout"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    s.once("connect", () => {
      clearTimeout(timer);
      s.removeAllListeners("error");
      resolve(s);
    });
    s.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** Where a holder leaves Pi's exit when no host agent was there to hear it. */
export function holderExitPath(socketPath: string): string {
  return `${socketPath}.exit.json`;
}

/**
 * The host agent's marker beside a holder's socket: a text file holding the PiFi session id the
 * holder belongs to, so a terminal on this machine can find and attach to it directly.
 */
export function sessionMarkerPath(socketPath: string): string {
  return `${socketPath}.session`;
}

/**
 * Beside the socket of a holder `pifi run` started: the holder's pid, written right after spawn
 * so a host agent's startup sweep keeps the holder before its Pi has written the meta file. The
 * holder removes it when it shuts down.
 */
export function launchMarkerPath(socketPath: string): string {
  return `${socketPath}.launch`;
}

/**
 * Beside the socket of a holder `pifi run` started: written by the host agent instead of adopting
 * it when its Pi opened a session that is already live or that PiFi manages (a task's, a policy's
 * or a web-controlled one). `pifi run` then stops that holder and attaches to the session instead.
 * JSON `{ sessionId, reason: "live" | "managed" }`.
 */
export function redirectPath(socketPath: string): string {
  return `${socketPath}.redirect`;
}

/**
 * `<runtime dir>/host.pid`: the running host agent's pid, written once it starts and removed when
 * it stops, so `pifi run` can tell a host agent that is there from one that ran here once.
 */
export function hostPidPath(runtimeDir: string): string {
  return join(runtimeDir, "host.pid");
}

/** The holder pid in a launch marker, or null when there is none. */
export function readLaunchPid(socketPath: string): number | null {
  try {
    const pid = Number(readFileSync(launchMarkerPath(socketPath), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * `args` with `-e <path>` before the first `--` (everything after it is Pi's message), or at the
 * end when there is none.
 */
export function withExtension(args: readonly string[], path: string): string[] {
  const end = args.indexOf("--");
  return end < 0 ? [...args, "-e", path] : [...args.slice(0, end), "-e", path, ...args.slice(end)];
}

/** A holder started and not yet connected to: its socket, log and process. */
export interface SpawnedHolder {
  socketPath: string;
  logPath: string;
  pid: number | undefined;
  /** SIGTERM the holder: it stops Pi, or exits at once when Pi was never spawned. */
  kill(): void;
}

/**
 * Start a detached terminal holder running interactive Pi with PiFi's terminal extension. With
 * `launch: "terminal"` (`pifi run`), Pi learns it was started from a terminal: it writes the meta
 * file the host agent adopts it by, and keeps local tool permissions.
 */
export function spawnHolder(opts: PiTerminalStartOptions): SpawnedHolder {
  const runtimeDir = opts.runtimeDir ?? join(tmpdir(), "pifi");
  const socketPath = shortSocketPath(runtimeDir, "term");
  const env = childEnv(opts.env);
  delete env.PIFI_BRIDGE_SOCKET;
  delete env.PIFI_HOLDER_CONFIG;
  delete env.PIFI_LAUNCH;
  env.PIFI_CONTROL_SOCKET = socketPath;
  if (opts.launch === "terminal") env.PIFI_LAUNCH = "terminal";
  // The copy the holder loads is the one that controls this Pi, not a global shim that may be
  // another PiFi version (see pifi-terminal.ts).
  env.PIFI_TERMINAL_EXTENSION = terminalExtensionPath();
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  // Pi reports OSC 7501 to the holder from the start, before any viewer attaches.
  env.PI_PROGRAM_STATUS = "1";
  // The holder is Pi's terminal; a token from the agent's own terminal must not reach Pi.
  delete env.OSC7577_TOKEN;
  const cfg = {
    socketPath,
    piBin: opts.piBin ?? "pi",
    args: withExtension(opts.args, terminalExtensionPath()),
    cwd: opts.cwd,
    env,
    cols: opts.cols ?? 120,
    rows: opts.rows ?? 40,
    sizing: ((v) => (v === "latest" || v === "smallest" ? v : "owner"))(
      process.env.PIFI_TERMINAL_SIZING,
    ),
  };
  const logPath = opts.logPath ?? join(dirname(socketPath), `${basename(socketPath, ".sock")}.log`);
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const fd = openSync(logPath, "a", 0o600);
  let holderPid: number | undefined;
  // The holder's SIGTERM handler stops Pi, or exits at once when Pi was never spawned.
  const kill = () => {
    if (holderPid === undefined) return;
    try {
      process.kill(holderPid, "SIGTERM");
    } catch {
      // already gone
    }
  };
  try {
    const child = spawn(process.execPath, [holderScriptPath()], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: childEnv({ PIFI_HOLDER_CONFIG: JSON.stringify(cfg) }),
    });
    child.on("error", () => {
      // reported by the caller's connect timeout
    });
    holderPid = child.pid;
    child.unref();
    try {
      if (opts.launch === "terminal" && holderPid !== undefined)
        writeFileSync(launchMarkerPath(socketPath), String(holderPid), { mode: 0o600 });
      opts.onHolderSpawn?.(child, socketPath);
    } catch (error) {
      kill();
      throw error;
    }
  } finally {
    closeSync(fd);
  }
  return { socketPath, logPath, pid: holderPid, kill };
}

/** Pi's exit as a holder saved it, or null. Does not delete the file. */
export function readHolderExit(socketPath: string): {
  code: number | null;
  signal: NodeJS.Signals | null;
  screen: string[];
  /** What the extension saw of Pi's shutdown; absent from older holders. */
  shutdown?: PiShutdown;
} | null {
  try {
    const rec = JSON.parse(readFileSync(holderExitPath(socketPath), "utf8"));
    if (!rec || typeof rec !== "object") return null;
    return {
      code: typeof rec.code === "number" ? rec.code : null,
      signal: typeof rec.signal === "string" ? (rec.signal as NodeJS.Signals) : null,
      screen: Array.isArray(rec.screen)
        ? rec.screen.filter((l: unknown) => typeof l === "string")
        : [],
      ...(rec.shutdown && typeof rec.shutdown === "object"
        ? {
            shutdown: {
              reason: typeof rec.shutdown.reason === "string" ? rec.shutdown.reason : null,
              signal: typeof rec.shutdown.signal === "string" ? rec.shutdown.signal : null,
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}

function logTail(path: string): string {
  try {
    return readFileSync(path, "utf8").trim().split("\n").slice(-3).join(" | ");
  } catch {
    return "";
  }
}

const MAX_RECONNECTS = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

/**
 * Interactive Pi in a PiFi terminal holder, controlled through the PiFi terminal
 * extension. Same command and event surface as `PiRpcProcess`; the process belongs to the holder,
 * so `detach()` lets a host agent go away and `attach()` come back.
 *
 * Extra events: `ui_closed` ({id, by}), `gap` (holder dropped buffered records), `capabilities`
 * ({remoteDialogs, fingerprint}), `shutdown` ({reason, signal}: Pi's session is shutting down,
 * for a quit or a switch to another session in the same Pi).
 */
export class PiTerminalProcess extends EventEmitter implements PiTransport {
  readonly socketPath: string;
  pid: number | undefined = undefined;
  bridgeConnected = false;
  remoteDialogs = false;
  treeNavigation = false;
  safeReload = false;
  /**
   * The extension writes the meta for the session a `/new`, `/resume` or `/fork` switches to, so
   * the host can adopt it as a session of its own (false from older extensions).
   */
  switchMeta = false;
  helloRuntimeId: string | null = null;
  helloSequence = 0;
  /** Fingerprint of the extension code Pi loaded (bridge/fingerprint.ts); null from older ones. */
  fingerprint: string | null = null;
  readonly stderr = "";
  private socket: Socket;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly bridgePending = new BridgeRequests();
  private bridgeFeatures: BridgeFeatures | null = null;
  private readonly agentRequests = new Set<string>();
  private nextId = 0;
  private seq = 0;
  private closeRequested = false;
  private detached = false;
  private reconnects = 0;
  /** Set when close() gave up on the holder: a closed socket then ends the session. */
  private abandoned = false;
  private exitInfo: PiExit | null = null;
  private shutdown: PiShutdown | null = null;
  private resolveExit!: (info: PiExit) => void;
  private readonly exitPromise: Promise<PiExit>;

  private constructor(socketPath: string, socket: Socket) {
    super();
    this.socketPath = socketPath;
    this.socket = socket;
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
    this.bind(socket);
  }

  /** Wire a control socket: records in, close handling (reconnect, then give up), role hello. */
  private bind(socket: Socket): void {
    socket.on("error", () => {
      // surfaced through close
    });
    JsonlReader.attach(
      socket,
      (record) => {
        if (socket === this.socket && !this.detached && !this.exitInfo) this.onRecord(record);
      },
      (err, line) => this.emit("protocol_error", err, line),
    );
    socket.on("close", () => {
      if (this.detached || this.exitInfo || socket !== this.socket) return;
      this.resetBridge("Terminal control socket closed");
      if (this.abandoned || this.reconnects >= MAX_RECONNECTS) {
        this.finishLost();
        return;
      }
      void this.reconnect();
    });
    socket.write(`${JSON.stringify({ role: "control" })}\n`);
  }

  /**
   * The control socket closed while Pi was still running (a hiccup, or a second controller): the
   * holder buffers the extension's output until a control attaches, so reconnect and carry on.
   */
  private async reconnect(): Promise<void> {
    this.reconnects++;
    for (let i = 0; i < 3; i++) {
      try {
        const s = await connectOnce(this.socketPath, 1000);
        if (this.detached || this.exitInfo) {
          s.destroy();
          return;
        }
        this.socket = s;
        this.bind(s);
        this.emit("reconnected");
        return;
      } catch {
        await sleep(200);
      }
    }
    this.finishLost();
  }

  /** The holder is gone: report what it saved of Pi's exit, if anything. */
  private finishLost(): void {
    const saved = readHolderExit(this.socketPath);
    this.finish({
      code: saved?.code ?? null,
      signal: saved?.signal ?? null,
      requested: this.closeRequested,
      screen: saved?.screen,
      shutdown: this.shutdown,
    });
  }

  /** Start a holder running interactive Pi and attach to it. */
  static async start(opts: PiTerminalStartOptions): Promise<PiTerminalProcess> {
    const { socketPath, logPath, kill: killHolder } = spawnHolder(opts);
    const deadline = Date.now() + 10_000;
    const canceled = () => {
      killHolder();
      return new PiRpcError("spawn", START_CANCELED, "transport");
    };
    for (;;) {
      if (opts.signal?.aborted) throw canceled();
      try {
        const socket = await connectOnce(socketPath, 1000);
        return new PiTerminalProcess(socketPath, socket);
      } catch {
        if (opts.signal?.aborted) throw canceled();
        if (Date.now() > deadline) {
          const tail = logTail(logPath);
          killHolder();
          throw new PiRpcError(
            "spawn",
            `Terminal holder did not start${tail ? `: ${tail}` : ""} (log: ${logPath})`,
            "transport",
          );
        }
        await sleep(100);
      }
    }
  }

  /** Attach to a running holder (after a host-agent restart). */
  static async attach(socketPath: string, timeoutMs = 3000): Promise<PiTerminalProcess> {
    let socket: Socket;
    try {
      socket = await connectOnce(socketPath, timeoutMs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ECONNREFUSED") {
        const saved = readHolderExit(socketPath);
        if (saved) {
          rmSync(holderExitPath(socketPath), { force: true });
          throw new PiRpcError(
            "attach",
            `Pi exited while the host agent was away (code ${saved.code}, signal ${saved.signal})${screenTail(saved.screen)}`,
            "transport",
          );
        }
        throw new PiRpcError("attach", "Terminal holder not running", "transport");
      }
      throw new PiRpcError(
        "attach",
        `Cannot reach the terminal holder: ${(err as Error).message}`,
        "transport",
      );
    }
    return new PiTerminalProcess(socketPath, socket);
  }

  get exited(): PiExit | null {
    return this.exitInfo;
  }

  waitForExit(): Promise<PiExit> {
    return this.exitPromise;
  }

  request<T = any>(cmd: { type: string; [key: string]: unknown }, timeoutMs = 60000): Promise<T> {
    if (this.exitInfo || this.detached) {
      return Promise.reject(new PiRpcError(cmd.type, "Pi is not running", "transport"));
    }
    const id = `sy-${++this.nextId}`;
    return new Promise<T>((resolve, reject) => {
      // No timer for `timeoutMs <= 0` (or not finite): setTimeout would fire at once.
      const timer =
        timeoutMs > 0 && Number.isFinite(timeoutMs)
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(
                new PiRpcError(
                  cmd.type,
                  `Pi did not answer ${cmd.type} within ${timeoutMs} ms`,
                  "timeout",
                ),
              );
            }, timeoutMs)
          : undefined;
      this.pending.set(id, { command: cmd.type, resolve, reject, timer });
      writeJsonl(this.socket, { ...cmd, id }).catch((err: Error) => {
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        reject(new PiRpcError(cmd.type, `Could not write to Pi: ${err.message}`, "transport"));
      });
    });
  }

  bridgeRequest<T = unknown>(
    method: BridgeMethod,
    args: unknown,
    options?: BridgeRequestOptions,
  ): Promise<T> {
    if (this.exitInfo || this.detached || this.socket.destroyed || !this.bridgeFeatures) {
      return Promise.reject(new PiRpcError(method, "Bridge is not connected", "transport"));
    }
    if (method === "configure") this.agentRequests.clear();
    const socket = this.socket;
    return this.bridgePending.request<T>(
      method,
      args,
      (frame) => writeJsonl(socket, frame),
      options,
    );
  }

  replyAgent(frame: BridgeAgentResult): void {
    const reply = validateAgentResult(frame);
    const key = JSON.stringify([reply.runtimeId, reply.bindingId, reply.requestId]);
    if (!this.agentRequests.delete(key) || this.detached || this.exitInfo) return;
    void writeJsonl(this.socket, reply).catch(() => {});
  }

  respondUi(id: string, body: PiUiResponseBody): Promise<void> {
    return writeJsonl(this.socket, { type: "extension_ui_response", id, ...body });
  }

  /** Ask Pi to quit, then SIGTERM, then SIGKILL through the holder. */
  async close(opts: { graceMs?: number; termMs?: number } = {}): Promise<PiExit> {
    this.closeRequested = true;
    if (this.exitInfo) return this.exitInfo;
    const graceMs = opts.graceMs ?? 10000;
    const termMs = opts.termMs ?? 3000;
    const wait = (ms: number) =>
      Promise.race([this.exitPromise, sleep(ms).then(() => null as PiExit | null)]);
    this.request({ type: "shutdown" }, 5000).catch(() => {});
    let info = await wait(graceMs);
    if (info) return info;
    this.kill("SIGTERM");
    info = await wait(termMs);
    if (info) return info;
    this.kill("SIGKILL");
    info = await wait(5000);
    if (info) return info;
    this.abandoned = true;
    this.socket.destroy();
    return this.exitPromise;
  }

  kill(signal: NodeJS.Signals = "SIGTERM", requested = false): void {
    if (requested) this.closeRequested = true;
    writeJsonl(this.socket, { type: "holder_kill", signal }).catch(() => {});
  }

  /** Let go of the holder without stopping Pi; no `exit` is emitted. */
  detach(): void {
    this.detached = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new PiRpcError(p.command, "Detached from the terminal holder", "transport"));
    }
    this.pending.clear();
    this.resetBridge("Detached from the terminal holder");
    this.socket.destroy();
  }

  private resetBridge(reason: string, resetTerminalCapabilities = true): void {
    this.bridgePending.cancel(reason);
    this.bridgeFeatures = null;
    this.agentRequests.clear();
    if (resetTerminalCapabilities) {
      this.bridgeConnected = false;
      this.switchMeta = false;
    }
    if (
      resetTerminalCapabilities &&
      (this.treeNavigation || this.safeReload || this.fingerprint !== null)
    ) {
      this.treeNavigation = false;
      this.safeReload = false;
      this.helloRuntimeId = null;
      this.fingerprint = null;
      this.emit("capabilities", {
        remoteDialogs: this.remoteDialogs,
        fingerprint: this.fingerprint,
        treeNavigation: false,
        safeReload: false,
      });
    }
    this.emit("bridge_lost");
  }

  private finish(info: PiExit): void {
    if (this.exitInfo) return;
    this.exitInfo = info;
    const reason = `Pi exited (code ${info.code}, signal ${info.signal})${screenTail(info.screen)}`;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new PiRpcError(p.command, reason, "transport"));
    }
    this.pending.clear();
    this.resetBridge(reason);
    this.socket.destroy();
    this.resolveExit(info);
    this.emit("exit", info);
  }

  private onRecord(record: unknown): void {
    if (!record || typeof record !== "object") return;
    const rec = record as Record<string, any>;
    try {
      const local = parseBridgeRecord(record);
      if (local?.type === "bridge.receipt") {
        this.bridgePending.receive(local);
        return;
      }
      if (local?.type === "agent.hello") {
        this.bridgePending.setHello(local);
        this.agentRequests.clear();
        this.bridgeFeatures = local;
        this.bridgeConnected = true;
        this.emit("bridge_features", local);
        return;
      }
      if (local?.type === "agent.request") {
        if (!this.bridgePending.accepts(local)) return;
        const key = JSON.stringify([local.runtimeId, local.bindingId, local.requestId]);
        if (this.agentRequests.has(key)) return;
        if (this.agentRequests.size >= 256) throw new Error("Too many pending agent requests");
        this.agentRequests.add(key);
        this.emit("agent_request", local);
        return;
      }
    } catch (error) {
      this.emit("protocol_error", error, JSON.stringify(record));
      return;
    }
    switch (rec.type) {
      case "response": {
        const id = typeof rec.id === "string" ? rec.id : undefined;
        const p = id ? this.pending.get(id) : undefined;
        if (!p || !id) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        if (rec.success === false) {
          // `holder: true` marks a failure of the holder itself, not Pi's answer.
          p.reject(
            new PiRpcError(
              p.command,
              String(rec.error),
              rec.holder === true ? "transport" : "rejected",
            ),
          );
        } else p.resolve(rec.data);
        return;
      }
      case "extension_ui_request": {
        // Only `portable_ui_request` may carry a portable declaration.
        const { portable: _, ...request } = rec;
        this.emit("ui_request", request as PiUiRequest);
        return;
      }
      case "portable_ui_request": {
        if (typeof rec.id !== "string" || rec.ack !== 1) return;
        // An internal carrier shaped like an editor dialog (the existing interaction source).
        // The host claims it by `portable` and never shows it as an editor.
        const title = (rec.portable as { title?: unknown } | null)?.title;
        this.emit("ui_request", {
          type: "extension_ui_request",
          id: rec.id,
          method: "editor",
          title: typeof title === "string" ? title : "",
          ack: 1,
          ...(typeof rec.runtimeId === "string" ? { runtimeId: rec.runtimeId } : {}),
          portable: rec.portable ?? null,
        } satisfies PiDialogRequest);
        return;
      }
      case "extension_ui_closed":
        this.emit("ui_closed", { id: String(rec.id), by: rec.by === "pi" ? "pi" : "terminal" });
        return;
      case "ui_prompt": {
        const ev: BridgeEvent = {
          type: rec.event === "ui_prompt_end" ? "ui_prompt_end" : "ui_prompt_start",
          kind: typeof rec.kind === "string" ? rec.kind : "unknown",
          title: typeof rec.title === "string" ? rec.title : null,
          remoteBacked: rec.remoteBacked === true,
          seq: ++this.seq,
          at: new Date().toISOString(),
          pid: this.pid ?? 0,
        } as BridgeEvent;
        this.emit("bridge", ev);
        return;
      }
      case "pi_shutdown":
        this.shutdown = {
          reason: typeof rec.reason === "string" ? rec.reason : null,
          signal: typeof rec.signal === "string" ? rec.signal : null,
        };
        this.emit("shutdown", { ...this.shutdown });
        return;
      case "extension_hello": {
        // A reloaded extension after /new in a holder means Pi is still running.
        this.shutdown = null;
        this.bridgeConnected = true;
        this.remoteDialogs = rec.remoteDialogs === true;
        this.treeNavigation = rec.treeNavigation === true;
        this.safeReload = rec.safeReload === true;
        this.switchMeta = rec.switchMeta === true;
        this.helloSequence++;
        this.helloRuntimeId = typeof rec.runtimeId === "string" ? rec.runtimeId : null;
        this.fingerprint = typeof rec.fingerprint === "string" ? rec.fingerprint : null;
        this.emit("bridge", {
          type: "hello",
          title: null,
          seq: ++this.seq,
          at: new Date().toISOString(),
          pid: typeof rec.pid === "number" ? rec.pid : (this.pid ?? 0),
        } as BridgeEvent);
        this.emit("capabilities", {
          remoteDialogs: this.remoteDialogs,
          fingerprint: this.fingerprint,
          treeNavigation: this.treeNavigation,
          safeReload: this.safeReload,
          runtimeId: this.helloRuntimeId,
        });
        // Every hello is a new attachment or runtime, which starts with portable dialogs off.
        if (rec.portableUi === 1 && this.helloRuntimeId) {
          this.request({ type: "enable_portable_ui", runtimeId: this.helloRuntimeId }, 5000).catch(
            () => {},
          );
        }
        return;
      }
      case "holder_status":
        if (typeof rec.piPid === "number") this.pid = rec.piPid;
        return;
      case "holder_gap":
        this.emit("gap");
        return;
      case "holder_program_status": {
        const root = programStatusOf(rec.root);
        if (root !== undefined) this.emit("program_status", root);
        return;
      }
      case "holder_viewers": {
        const viewers = viewersOf(rec.viewers);
        if (viewers) this.emit("viewers", viewers);
        return;
      }
      case "holder_exit":
        this.finish({
          code: typeof rec.code === "number" ? rec.code : null,
          signal: typeof rec.signal === "string" ? (rec.signal as NodeJS.Signals) : null,
          requested: this.closeRequested,
          screen: Array.isArray(rec.screen)
            ? rec.screen.filter((l: unknown) => typeof l === "string")
            : undefined,
          shutdown: this.shutdown,
        });
        return;
      case "mcp_state": {
        const parsed = parseMcpState(rec);
        if (parsed) this.emit("mcp_state", parsed);
        return;
      }
      case "plugin_state": {
        const parsed = parsePluginState(rec);
        if (parsed) this.emit("plugin_state", parsed);
        return;
      }
      case "evidence": {
        const parsed = parseEvidence(rec);
        if (parsed) this.emit("evidence", parsed);
        return;
      }
      default:
        if (
          rec.type === "pifi_native" &&
          this.bridgeFeatures &&
          rec.sessionId !== this.bridgeFeatures.nativeSessionId
        ) {
          // The new session's extension hello precedes this event; its terminal capability is
          // independent of the agent-request binding being reset here.
          this.resetBridge("Native session changed", false);
        }
        this.emit("event", rec);
    }
  }
}

export interface HolderSweep {
  /** Holders nobody referenced, stopped. */
  killed: string[];
  /** Dead sockets removed. */
  removed: string[];
  /** Sockets that accept a connection but never answered (left alone). */
  unreachable: string[];
  /** Exit files and old logs deleted. */
  filesDeleted: number;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Stop terminal holders no session record refers to (their Pi session file is safe on disk, so at
 * most an in-flight turn is lost), remove dead sockets, and delete exit files and old logs that
 * belong to no kept holder. `dirs` must be directories this agent alone writes sockets to (see
 * `socketDirs`), and `keep` the socket paths still in use.
 */
export async function sweepHolders(opts: {
  dirs: string[];
  keep: Set<string>;
  /** Logs of unreferenced holders older than this are deleted (default 7 days). */
  maxAgeMs?: number;
  now?: number;
}): Promise<HolderSweep> {
  const out: HolderSweep = { killed: [], removed: [], unreachable: [], filesDeleted: 0 };
  const keep = new Set([...opts.keep].map((p) => resolve(p)));
  const maxAgeMs = opts.maxAgeMs ?? SEVEN_DAYS_MS;
  const now = opts.now ?? Date.now();
  const list = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  for (const dir of opts.dirs) {
    const socks = list(dir).filter((f) => /^term-.*\.sock$/.test(f));
    await Promise.all(
      socks.map(async (f) => {
        const path = join(dir, f);
        if (keep.has(resolve(path))) return;
        try {
          const probe = await connectOnce(path, 1000);
          probe.destroy();
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ECONNREFUSED" || code === "ENOENT" || code === "ENOTSOCK") {
            rmSync(path, { force: true });
            out.removed.push(path);
          } else {
            out.unreachable.push(path);
          }
          return;
        }
        let proc: PiTerminalProcess;
        try {
          proc = await PiTerminalProcess.attach(path, 1000);
        } catch {
          out.unreachable.push(path);
          return;
        }
        const exited = (ms: number) =>
          Promise.race([proc.waitForExit().then(() => true), sleep(ms).then(() => false)]);
        proc.kill("SIGTERM", true);
        if (!(await exited(3000))) {
          proc.kill("SIGKILL", true);
          if (!(await exited(2000))) proc.detach();
        }
        out.killed.push(path);
      }),
    );
    const gone = new Set([...out.removed, ...out.killed].map((p) => resolve(p)));
    for (const f of list(dir)) {
      const path = join(dir, f);
      const sock = f
        .replace(/\.(exit\.json|spec\.json|json|session|launch|redirect)$/, "")
        .replace(/\.log$/, ".sock");
      const sockPath = resolve(join(dir, sock));
      if (keep.has(sockPath)) continue;
      try {
        if (/^term-.*\.sock\.exit\.json$/.test(f)) {
          rmSync(path, { force: true });
          out.filesDeleted++;
        } else if (
          /^term-.*\.sock\.(spec\.json|json|session|launch|redirect)$/.test(f) &&
          (gone.has(sockPath) || !existsSync(sockPath))
        ) {
          // The launch marker, meta, spec and redirect of a launched holder and the host's session
          // marker, once their holder is gone.
          rmSync(path, { force: true });
          out.filesDeleted++;
        } else if (/^term-.*\.log$/.test(f) && now - statSync(path).mtimeMs > maxAgeMs) {
          rmSync(path, { force: true });
          out.filesDeleted++;
        }
      } catch {
        // best effort
      }
    }
  }
  return out;
}

export interface HolderViewer {
  id: string;
  clientId: string | null;
  paneId: string | null;
  machine: string | null;
  auto: boolean;
  leader: boolean;
  passive: boolean;
}

/** The holder's viewer list; undefined when malformed. */
export function viewersOf(raw: unknown): HolderViewer[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const str = (x: unknown) => (typeof x === "string" && x !== "" ? x.slice(0, 200) : null);
  const out: HolderViewer[] = [];
  for (const v of raw.slice(0, 50)) {
    if (!v || typeof v !== "object" || typeof v.id !== "string") continue;
    out.push({
      id: v.id,
      clientId: str(v.clientId),
      paneId: str(v.paneId),
      machine: str(v.machine),
      auto: v.auto === true,
      leader: v.leader === true,
      passive: v.passive === true,
    });
  }
  return out;
}

/** The holder's OSC 7501 root report: null after `clear`, undefined when malformed. */
export function programStatusOf(raw: unknown): ProgramStatus | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (!(PROGRAM_STATES as readonly unknown[]).includes(r.state)) return undefined;
  const out: ProgramStatus = { state: r.state as ProgramState };
  if ((BLOCKED_KINDS as readonly unknown[]).includes(r.kind)) out.kind = r.kind as BlockedKind;
  if (typeof r.msg === "string" && r.msg) out.msg = clipText(r.msg);
  return out;
}
