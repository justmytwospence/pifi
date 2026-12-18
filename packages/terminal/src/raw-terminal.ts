import { createConnection } from "node:net";
import {
  PROGRAM_STATUS_QUERY,
  type ProgramStatus,
  programStatusSequence,
  type TerminalViewer,
  TermServerToViewer,
  type TermViewerToServer,
} from "@pifi/protocol";
import WebSocket from "ws";
import { resumeClearReport, resumeReport, validResumeToken } from "./program-resume.js";

/** Ctrl+]: leaves the terminal; the session keeps running. */
export const DETACH_KEY = 0x1d;

/**
 * Ctrl+] once Pi has switched on the kitty keyboard protocol (a press or repeat, `CSI 93;5u`) or
 * xterm's modifyOtherKeys (`CSI 27;5;93~`): terminals that speak them no longer send 0x1d.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal key sequences are the input here.
const DETACH_SEQUENCE = /\x1b\[93;5(?::[12])?u|\x1b\[27;5;93~/;
/** The kitty protocol's release of Ctrl+]: never forwarded, so Pi does not see half a key. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal key sequences are the input here.
const DETACH_RELEASE = /\x1b\[93;5:3u/g;

/** Where the first detach key is in `buf` (the byte 0x1d or a kitty or modifyOtherKeys form). */
export function findDetach(buf: Buffer): { at: number; length: number } | null {
  const byte = buf.indexOf(DETACH_KEY);
  // latin1 keeps one character per byte, so string offsets are byte offsets.
  const m = DETACH_SEQUENCE.exec(buf.toString("latin1"));
  if (m && (byte < 0 || m.index < byte)) return { at: m.index, length: m[0].length };
  return byte >= 0 ? { at: byte, length: 1 } : null;
}

/** `buf` without kitty release events of the detach key. */
function dropDetachRelease(buf: Buffer): Buffer {
  const s = buf.toString("latin1");
  DETACH_RELEASE.lastIndex = 0;
  if (!DETACH_RELEASE.test(s)) return buf;
  return Buffer.from(s.replace(DETACH_RELEASE, ""), "latin1");
}

/**
 * Written when leaving, so modes Pi switched on in this terminal do not linger: pop Kitty keyboard
 * flags, bracketed paste off, mouse reporting off, leave the alternate screen, reset attributes,
 * show the cursor.
 */
export const TERMINAL_RESET =
  "\x1b[<u\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1049l\x1b[0m\x1b[?25h";

/** Device attributes (DA1): every terminal answers, so a reply before 7501's means no 7501. */
const DA1_QUERY = "\x1b[c";
const STATUS_REPLY = "\x1b]7501;?";
const DA1_REPLY = "\x1b[?";
const MAX_PROBE_REPLY = 4096;
const ESC = 0x1b;
const BEL = 0x07;
const CAN = 0x18;

/** Observe the byte stream without changing it. Only insert local OSCs at ground boundaries. */
class OutputBoundary {
  private state: "ground" | "escape" | "intermediate" | "csi" | "osc" | "string" = "ground";
  private continuation = 0;
  private c1Lead = false;

  get safe(): boolean {
    return this.state === "ground" && this.continuation === 0;
  }

  feed(chunk: Buffer): void {
    for (const byte of chunk) {
      if (this.continuation > 0 && byte >= 0x80 && byte <= 0xbf) {
        this.continuation--;
        if (this.c1Lead && byte <= 0x9f) this.control(byte);
        continue;
      }
      // An ASCII byte or a new lead ends any malformed partial character.
      this.c1Lead = byte === 0xc2;
      this.continuation =
        byte >= 0xc2 && byte <= 0xdf
          ? 1
          : byte >= 0xe0 && byte <= 0xef
            ? 2
            : byte >= 0xf0 && byte <= 0xf4
              ? 3
              : 0;
      if (this.continuation === 0) this.control(byte);
    }
  }

  private control(byte: number): void {
    if (byte === CAN || byte === 0x1a || byte === 0x9c) {
      this.state = "ground"; // CAN, SUB, ST
    } else if (byte === ESC) {
      this.state = "escape";
    } else if (byte === 0x9b) {
      this.state = "csi";
    } else if (byte === 0x9d) {
      this.state = "osc";
    } else if (byte === 0x90 || byte === 0x98 || byte === 0x9e || byte === 0x9f) {
      this.state = "string"; // DCS, SOS, PM, APC
    } else if (this.state === "osc" && byte === BEL) {
      this.state = "ground";
    } else if (this.state === "csi" && byte >= 0x40 && byte <= 0x7e) {
      this.state = "ground";
    } else if (this.state === "escape" || this.state === "intermediate") {
      if (this.state === "escape" && byte === 0x5b)
        this.state = "csi"; // ESC [
      else if (this.state === "escape" && byte === 0x5d)
        this.state = "osc"; // ESC ]
      else if (
        this.state === "escape" &&
        (byte === 0x50 || byte === 0x58 || byte === 0x5e || byte === 0x5f)
      )
        this.state = "string"; // ESC P, X, ^, _
      else if (byte >= 0x20 && byte <= 0x2f) this.state = "intermediate";
      else if (byte >= 0x30 && byte <= 0x7e) this.state = "ground"; // includes ESC \\ (ST)
    }
  }
}

/** Filter only our two outstanding replies; the first answer selects capability. */
class ProbeReplies {
  private candidate: number[] = [];
  private candidateOffline = false;
  private status = true;
  private da1 = true;

  constructor(private readonly select: (mode: "on" | "off") => void) {}

  feed(chunk: Buffer, offline = false): Buffer {
    const input: number[] = [];
    for (const byte of chunk) this.readByte(byte, input, offline);
    return Buffer.from(input);
  }

  discardBufferedInput(): void {
    // Keep recognizing a split probe reply, but never flush old bytes into a new socket.
    if (this.candidate.length > 0) this.candidateOffline = true;
  }

  flush(): Buffer {
    const input = Buffer.from(this.candidateOffline ? [] : this.candidate);
    this.candidate = [];
    this.candidateOffline = false;
    return input;
  }

  private readByte(byte: number, input: number[], offline: boolean): void {
    const n = this.candidate.length;
    if (n === 0) {
      if (byte === ESC && (this.status || this.da1)) {
        this.candidate.push(byte);
        this.candidateOffline = offline;
      } else if (!offline) input.push(byte);
      return;
    }
    this.candidateOffline ||= offline;

    const prefix =
      (n === 1 ? byte : this.candidate[1]) === 0x5d
        ? this.status && STATUS_REPLY
        : this.da1 && DA1_REPLY;
    if (prefix) {
      const osc = prefix === STATUS_REPLY;
      const afterEsc = n > prefix.length && this.candidate[n - 1] === ESC;
      const complete =
        n >= prefix.length && (osc ? (afterEsc ? byte === 0x5c : byte === BEL) : byte === 0x63);
      if (complete) {
        if (osc) this.status = false;
        else this.da1 = false;
        this.candidate = [];
        this.candidateOffline = false;
        this.select(osc ? "on" : "off");
        return;
      }
      const partial =
        n < prefix.length
          ? byte === prefix.charCodeAt(n)
          : osc
            ? !afterEsc
            : (byte >= 0x30 && byte <= 0x39) || byte === 0x3b;
      if (partial && n + 1 < MAX_PROBE_REPLY) {
        this.candidate.push(byte);
        return;
      }
    }

    // An OSC candidate can end with ESC awaiting ST. If ST didn't follow, that ESC can
    // instead start another reply. All other rejected bytes are ordinary input.
    const restart = n > 1 && this.candidate[n - 1] === ESC;
    if (!this.candidateOffline)
      input.push(...(restart ? this.candidate.slice(0, -1) : this.candidate));
    this.candidate = restart ? [ESC] : [];
    if (!restart) this.candidateOffline = false;
    this.readByte(byte, input, offline);
  }
}

/** `http(s)://host/base` -> `ws(s)://host/base/ws/terminal/<id>?cols=&rows=&status=1`. */
export function terminalWsUrl(
  coordinatorUrl: string,
  sessionId: string,
  cols: number,
  rows: number,
  viewer?: TerminalViewer,
): string {
  const u = new URL(coordinatorUrl.replace(/\/+$/, ""));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/ws/terminal/${encodeURIComponent(sessionId)}`;
  u.search = `?cols=${cols}&rows=${rows}&status=1${
    viewer ? `&viewer=${Buffer.from(JSON.stringify(viewer)).toString("base64url")}` : ""
  }`;
  u.hash = "";
  return u.toString();
}

export interface RawTerminalOptions {
  /** The coordinator to attach through; not needed with `local`. */
  coordinatorUrl?: string;
  credential?: string | null;
  /** The session to attach to through the coordinator; not needed with `local`. */
  sessionId?: string;
  /** Attach to a terminal holder on this machine directly, over its Unix socket. */
  local?: { socketPath: string };
  /** Who is viewing, reported to the session. */
  viewer?: TerminalViewer;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  WebSocketImpl?: typeof WebSocket;
  /** Read for `PIFI_PROGRAM_STATUS` and `OSC7577_TOKEN` (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** The command that brings this terminal back (OSC 7577), when it fully names the connection. */
  resume?: { argv: string[]; cwd: string };
  /**
   * The same, as it becomes known and changes (`pifi run` learns its session id after Pi starts,
   * and a `/new` in Pi makes it another one): called once with a `set` that registers its
   * argument at the next safe point each time it changes (null removes the registration).
   */
  onResume?: (set: (resume: { argv: string[]; cwd: string } | null) => void) => void;
  /** Each `status` frame: the session's state as an OSC 7501 root record (null when Pi is not running). */
  onStatus?: (status: ProgramStatus | null) => void;
  now?: () => number;
  /** How long to wait for the terminal to answer the OSC 7501 query (default 1000 ms). */
  probeTimeoutMs?: number;
  reconnectDelayMs?: (attempt: number) => number;
  /** How long to wait for the WebSocket upgrade (default 10 seconds). */
  connectTimeoutMs?: number;
  /** How long to wait for the holder's initial output after the upgrade (default 10 seconds). */
  attachTimeoutMs?: number;
}

export type RawTerminalResult = { reason: "detached" } | { reason: "closed"; message: string };

/** One connection to a session's terminal, through the coordinator or to a local holder. */
interface Transport {
  send(msg: TermViewerToServer): void;
  close(): void;
}

interface TransportHandlers {
  onOpen(): void;
  onFrame(msg: TermServerToViewer): void;
  /** The connection is gone: try again (`retry`), or give up with `message`. */
  onLost(retry: boolean, message: string): void;
}

type TransportFactory = (size: { cols: number; rows: number }, h: TransportHandlers) => Transport;

/** `/ws/terminal/<id>` on the coordinator, which relays to the session's host and holder. */
function webSocketTransport(opts: RawTerminalOptions, coordinatorUrl: string): TransportFactory {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const headers: Record<string, string> = {};
  if (opts.credential) headers.authorization = `Bearer ${opts.credential}`;
  return ({ cols, rows }, h) => {
    const socket = new Impl(
      terminalWsUrl(coordinatorUrl, opts.sessionId ?? "", cols, rows, opts.viewer),
      { headers },
    );
    let opened = false;
    let closed = false;
    socket.on("open", () => {
      if (closed) return;
      opened = true;
      h.onOpen();
    });
    socket.on("message", (raw) => {
      if (closed) return;
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const msg = TermServerToViewer.safeParse(json);
      if (msg.success) h.onFrame(msg.data);
    });
    socket.on("unexpected-response", (_req, res) => {
      if (closed) return;
      if (res.statusCode === 408 || res.statusCode === 429 || (res.statusCode ?? 0) >= 500) {
        h.onLost(true, `HTTP ${res.statusCode}`);
        return;
      }
      h.onLost(
        false,
        res.statusCode === 401
          ? "Not signed in to the coordinator (401)"
          : `The coordinator refused the terminal (HTTP ${res.statusCode})`,
      );
    });
    socket.on("error", () => {
      if (!closed) h.onLost(true, "Connection failed");
    });
    socket.on("close", () => {
      if (!closed) h.onLost(true, "Connection closed");
    });
    return {
      send: (msg) => {
        if (opened && !closed && socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify(msg));
      },
      close: () => {
        closed = true;
        socket.removeAllListeners();
        socket.on("error", () => {});
        try {
          socket.close();
        } catch {
          /* already closed */
        }
      },
    };
  };
}

/** Times a local holder may be lost (an error, or a close without `closed`) before giving up. */
const LOCAL_RETRIES = 3;

/**
 * A terminal holder on this machine, over its Unix socket: the viewer hello, then
 * newline-delimited JSON frames both ways, as the host's relay speaks to it.
 */
function unixTransport(opts: RawTerminalOptions, socketPath: string): TransportFactory {
  let lost = 0;
  return ({ cols, rows }, h) => {
    const socket = createConnection(socketPath);
    let closed = false;
    let buffered = "";
    const lose = (message: string) => {
      if (closed) return;
      closed = true;
      socket.destroy();
      if (lost++ < LOCAL_RETRIES) h.onLost(true, message);
      else h.onLost(false, "Terminal closed");
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      if (closed) return;
      const hello = {
        role: "viewer",
        cols,
        rows,
        status: true,
        viewer: opts.viewer ?? { clientId: null, paneId: null, machine: null, auto: false },
      };
      socket.write(`${JSON.stringify(hello)}\n`);
      h.onOpen();
    });
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        const line = buffered.slice(0, i);
        buffered = buffered.slice(i + 1);
        if (closed) return;
        let json: unknown;
        try {
          json = JSON.parse(line);
        } catch {
          continue;
        }
        const msg = TermServerToViewer.safeParse(json);
        if (!msg.success) continue;
        // Output means this connection reached Pi: a later loss gets fresh retries.
        if (msg.data.t === "out") lost = 0;
        if (msg.data.t === "closed") {
          // The holder said why: never retried.
          closed = true;
          socket.destroy();
        }
        h.onFrame(msg.data);
      }
    });
    socket.on("error", (err) => lose(err.message));
    socket.on("close", () => lose("Terminal closed"));
    return {
      send: (msg) => {
        if (!closed && !socket.destroyed && !socket.connecting)
          socket.write(`${JSON.stringify(msg)}\n`);
      },
      close: () => {
        closed = true;
        socket.removeAllListeners();
        socket.on("error", () => {});
        socket.destroy();
      },
    };
  };
}

/**
 * Attach this terminal to a session's Pi terminal, through the coordinator or (`local`) directly
 * to its holder on this machine: raw keystrokes in, Pi's screen out. Ctrl+] detaches.
 *
 * It also reports the session's state to this terminal with OSC 7501 when the terminal answers
 * the support query (`PIFI_PROGRAM_STATUS=1|0` overrides it), and registers itself for OSC 7577
 * resume when the terminal set `OSC7577_TOKEN`.
 */
export function runRawTerminal(opts: RawTerminalOptions): Promise<RawTerminalResult> {
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  if (!stdin.isTTY) {
    return Promise.reject(new Error("pifi tui needs an interactive terminal"));
  }
  let factory: TransportFactory;
  if (opts.local) {
    factory = unixTransport(opts, opts.local.socketPath);
  } else {
    // Reject malformed URLs rather than retrying them forever.
    try {
      if (!opts.sessionId) throw new Error("No session to attach to");
      const url = new URL(opts.coordinatorUrl ?? "");
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error("Invalid coordinator URL");
    } catch (err) {
      return Promise.reject(err);
    }
    factory = webSocketTransport(opts, opts.coordinatorUrl!);
  }
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const token = validResumeToken(env.OSC7577_TOKEN) ? env.OSC7577_TOKEN : null;
  const resume = token && opts.resume ? opts.resume : null;

  return new Promise<RawTerminalResult>((resolve) => {
    let transport: Transport | null = null;
    let opened = false;
    let initialized = false;
    let resumeRegistered = false;
    /** The resume last asked for (registered or pending), as `argv` and `cwd` in JSON. */
    let resumeKey: string | null = null;
    /** A resume report from `onResume`, written at the next safe point. */
    let pendingResume: { report: string; registers: boolean } | null = null;
    let connected = false;
    let attached = false;
    let recovering = false;
    let attempt = 0;
    let retryTimer: NodeJS.Timeout | null = null;
    let connectTimer: NodeJS.Timeout | null = null;
    let done = false;
    let statusMode: "probing" | "on" | "off" =
      env.PIFI_PROGRAM_STATUS === "1" ? "on" : env.PIFI_PROGRAM_STATUS === "0" ? "off" : "probing";
    let probe: ProbeReplies | null = null;
    let probeTimer: NodeJS.Timeout | null = null;
    const boundary = new OutputBoundary();
    let pendingStatus: ProgramStatus | null | undefined;
    let written: string | null = null;

    const writeResume = () => {
      if (recovering || pendingResume === null || !boundary.safe) return;
      stdout.write(pendingResume.report);
      resumeRegistered = pendingResume.registers;
      pendingResume = null;
    };
    const writeStatus = () => {
      writeResume();
      if (recovering || statusMode !== "on" || pendingStatus === undefined || !boundary.safe)
        return;
      const report = programStatusSequence(pendingStatus ?? { state: "clear" });
      pendingStatus = undefined;
      if (report === written) return;
      written = report;
      stdout.write(report);
    };
    const selectStatusMode = (mode: "on" | "off") => {
      if (statusMode !== "probing") return;
      statusMode = mode;
      if (mode === "off") pendingStatus = undefined;
      writeStatus();
    };

    const forwardInput = (input: Buffer) => {
      const buf = dropDetachRelease(input);
      if (buf.length === 0) return;
      const detach = findDetach(buf);
      if (detach) {
        if (attached && detach.at > 0)
          send({ t: "in", d: buf.subarray(0, detach.at).toString("base64") });
        finish({ reason: "detached" });
        return;
      }
      if (attached) send({ t: "in", d: buf.toString("base64") });
    };
    const onInput = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (!attached && findDetach(buf)) {
        finish({ reason: "detached" });
        return;
      }
      forwardInput(probe ? probe.feed(buf, !attached) : buf);
    };
    const onResize = () => {
      send({
        t: "resize",
        cols: Math.min(1000, Math.max(10, stdout.columns || 80)),
        rows: Math.min(500, Math.max(5, stdout.rows || 24)),
      });
    };
    const send = (msg: TermViewerToServer) => {
      if (connected) transport?.send(msg);
    };
    const finish = (result: RawTerminalResult) => {
      if (done) return;
      done = true;
      if (probeTimer) clearTimeout(probeTimer);
      if (retryTimer) clearTimeout(retryTimer);
      stdin.off("data", onInput);
      stdout.off("resize", onResize);
      if (opened) {
        try {
          stdin.setRawMode?.(false);
        } catch {
          // not a TTY anymore
        }
        stdin.pause();
        if (!boundary.safe) stdout.write(String.fromCharCode(CAN)); // Cancel an unfinished sequence before resetting.
        if (written !== null) {
          const clear = programStatusSequence({ state: "clear" });
          if (clear !== written) stdout.write(clear);
        }
        if (resumeRegistered && token)
          stdout.write(
            resumeClearReport({ pid: process.pid, time: Math.floor(now() / 1000) }, token),
          );
        stdout.write(`${TERMINAL_RESET}\r\n`);
      }
      disposeTransport();
      resolve(result);
    };

    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
    };
    const disposeTransport = () => {
      const old = transport;
      transport = null;
      connected = false;
      attached = false;
      clearConnectTimer();
      old?.close();
    };
    const retry = () => {
      if (done || retryTimer) return;
      probe?.discardBufferedInput();
      disposeTransport();
      if (!recovering) {
        recovering = true;
        if (!boundary.safe) {
          stdout.write(String.fromCharCode(CAN));
          boundary.feed(Buffer.from([CAN]));
        }
        if (written !== null) {
          stdout.write(programStatusSequence({ state: "clear" }));
          written = null;
        }
        pendingStatus = undefined;
        stdout.write("\r\nReconnecting to session… (Ctrl+] to detach)");
      }
      const delay = opts.reconnectDelayMs?.(attempt) ?? Math.min(500 * 2 ** attempt, 5000);
      attempt++;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };
    const connect = () => {
      if (done) return;
      const cols = Math.min(1000, Math.max(10, stdout.columns || 80));
      const rows = Math.min(500, Math.max(5, stdout.rows || 24));
      let current: Transport | null = null;
      const live = () => !done && current !== null && transport === current;
      const handlers: TransportHandlers = {
        onOpen: () => {
          if (!live()) return;
          clearConnectTimer();
          // The upgrade only reaches the coordinator. The holder paints a screen on attachment.
          connectTimer = setTimeout(retry, opts.attachTimeoutMs ?? 10_000);
          connected = true;
          if (
            initialized &&
            !probe &&
            env.PIFI_PROGRAM_STATUS !== "1" &&
            env.PIFI_PROGRAM_STATUS !== "0"
          ) {
            statusMode = "probing";
          }
          if (statusMode === "probing" && !probe) {
            const replies = new ProbeReplies(selectStatusMode);
            probe = replies;
            probeTimer = setTimeout(() => {
              probe = null;
              selectStatusMode("off");
              forwardInput(replies.flush());
            }, opts.probeTimeoutMs ?? 1000);
            probeTimer.unref?.();
            stdout.write(PROGRAM_STATUS_QUERY + DA1_QUERY);
          }
          if (!initialized && resume && token) {
            const report = resumeReport(
              { pid: process.pid, time: Math.floor(now() / 1000), ...resume },
              token,
            );
            if (report) {
              resumeRegistered = true;
              resumeKey = JSON.stringify([resume.argv, resume.cwd]);
              stdout.write(report);
            }
          }
          initialized = true;
        },
        onFrame: (msg) => {
          if (!live()) return;
          if (msg.t === "out") {
            clearConnectTimer();
            attached = true;
            attempt = 0;
            if (recovering) {
              stdout.write("\r\x1b[2K");
              recovering = false;
            }
            const chunk = Buffer.from(msg.d, "base64");
            boundary.feed(chunk);
            stdout.write(chunk);
            writeStatus();
          } else if (msg.t === "status") {
            opts.onStatus?.(msg.status);
            if (statusMode !== "off") pendingStatus = msg.status;
            writeStatus();
          } else if (msg.t === "closed") {
            if (msg.code === "host_unreachable") retry();
            else finish({ reason: "closed", message: msg.reason });
          }
        },
        onLost: (again, message) => {
          if (!live()) return;
          if (again) retry();
          else finish({ reason: "closed", message });
        },
      };
      try {
        current = factory({ cols, rows }, handlers);
      } catch {
        retry();
        return;
      }
      transport = current;
      connectTimer = setTimeout(retry, opts.connectTimeoutMs ?? 10_000);
    };
    opts.onResume?.((next) => {
      if (done || !token) return;
      const key = next ? JSON.stringify([next.argv, next.cwd]) : null;
      if (key === resumeKey) return;
      const time = Math.floor(now() / 1000);
      if (next) {
        const report = resumeReport({ pid: process.pid, time, ...next }, token);
        if (!report) return;
        pendingResume = { report, registers: true };
      } else {
        pendingResume = resumeRegistered
          ? { report: resumeClearReport({ pid: process.pid, time }, token), registers: false }
          : null;
      }
      resumeKey = key;
      if (attached) writeResume();
    });
    // Own the terminal even if the first handshake fails, so Ctrl+] remains available.
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onInput);
    stdout.on("resize", onResize);
    opened = true;
    connect();
  });
}
