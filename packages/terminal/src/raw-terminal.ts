import {
  PROGRAM_STATUS_QUERY,
  type ProgramStatus,
  programStatusSequence,
  type TerminalViewer,
  TermServerToViewer,
} from "@pifi/protocol";
import WebSocket from "ws";
import { resumeClearReport, resumeReport, validResumeToken } from "./program-resume.js";

/** Ctrl+]: leaves the terminal; the session keeps running. */
export const DETACH_KEY = 0x1d;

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
  coordinatorUrl: string;
  credential: string | null;
  sessionId: string;
  /** Who is viewing, reported to the session. */
  viewer?: TerminalViewer;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  WebSocketImpl?: typeof WebSocket;
  /** Read for `PIFI_PROGRAM_STATUS` and `OSC7577_TOKEN` (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** The command that brings this terminal back (OSC 7577), when it fully names the connection. */
  resume?: { argv: string[]; cwd: string };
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

/**
 * Attach this terminal to a session's Pi terminal through the coordinator: raw keystrokes in,
 * Pi's screen out. Ctrl+] detaches.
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
  // Reject malformed URLs rather than retrying them forever.
  try {
    const url = new URL(opts.coordinatorUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new Error("Invalid coordinator URL");
  } catch (err) {
    return Promise.reject(err);
  }
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const token = validResumeToken(env.OSC7577_TOKEN) ? env.OSC7577_TOKEN : null;
  const resume = token && opts.resume ? opts.resume : null;
  const headers: Record<string, string> = {};
  if (opts.credential) headers.authorization = `Bearer ${opts.credential}`;

  return new Promise<RawTerminalResult>((resolve) => {
    let ws: WebSocket | null = null;
    let opened = false;
    let initialized = false;
    let resumeRegistered = false;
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

    const writeStatus = () => {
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

    const forwardInput = (buf: Buffer) => {
      if (buf.length === 0) return;
      const i = buf.indexOf(DETACH_KEY);
      if (i >= 0) {
        if (attached && i > 0) send({ t: "in", d: buf.subarray(0, i).toString("base64") });
        finish({ reason: "detached" });
        return;
      }
      if (attached) send({ t: "in", d: buf.toString("base64") });
    };
    const onInput = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (!attached && buf.includes(DETACH_KEY)) {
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
    const send = (msg: unknown) => {
      if (connected && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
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
      disposeSocket();
      resolve(result);
    };

    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
    };
    const disposeSocket = () => {
      const old = ws;
      ws = null;
      connected = false;
      attached = false;
      clearConnectTimer();
      if (!old) return;
      old.removeAllListeners();
      old.on("error", () => {});
      try {
        old.close();
      } catch {
        /* already closed */
      }
    };
    const retry = () => {
      if (done || retryTimer) return;
      probe?.discardBufferedInput();
      disposeSocket();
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
      let socket: WebSocket;
      try {
        socket = new Impl(
          terminalWsUrl(opts.coordinatorUrl, opts.sessionId, cols, rows, opts.viewer),
          {
            headers,
          },
        );
      } catch {
        retry();
        return;
      }
      ws = socket;
      connectTimer = setTimeout(retry, opts.connectTimeoutMs ?? 10_000);
      socket.on("open", () => {
        if (ws !== socket || done) return;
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
            stdout.write(report);
          }
        }
        initialized = true;
      });
      socket.on("message", (raw) => {
        if (ws !== socket || done) return;
        let json: unknown;
        try {
          json = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const msg = TermServerToViewer.safeParse(json);
        if (!msg.success) return;
        if (msg.data.t === "out") {
          clearConnectTimer();
          attached = true;
          attempt = 0;
          if (recovering) {
            stdout.write("\r\x1b[2K");
            recovering = false;
          }
          const chunk = Buffer.from(msg.data.d, "base64");
          boundary.feed(chunk);
          stdout.write(chunk);
          writeStatus();
        } else if (msg.data.t === "status") {
          if (statusMode !== "off") pendingStatus = msg.data.status;
          writeStatus();
        } else if (msg.data.t === "closed") {
          if (msg.data.code === "host_unreachable") retry();
          else finish({ reason: "closed", message: msg.data.reason });
        }
      });
      socket.on("unexpected-response", (_req, res) => {
        if (ws !== socket || done) return;
        if (res.statusCode === 408 || res.statusCode === 429 || (res.statusCode ?? 0) >= 500) {
          retry();
          return;
        }
        finish({
          reason: "closed",
          message:
            res.statusCode === 401
              ? "Not signed in to the coordinator (401)"
              : `The coordinator refused the terminal (HTTP ${res.statusCode})`,
        });
      });
      socket.on("error", () => {
        if (ws === socket) retry();
      });
      socket.on("close", () => {
        if (ws === socket) retry();
      });
    };
    // Own the terminal even if the first handshake fails, so Ctrl+] remains available.
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on("data", onInput);
    stdout.on("resize", onResize);
    opened = true;
    connect();
  });
}
