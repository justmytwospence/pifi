import {
  PROGRAM_STATUS_QUERY,
  type ProgramStatus,
  programStatusSequence,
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
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const STATUS_REPLY = /\x1b\]7501;\?[^\x07\x1b]*(?:\x07|\x1b\\)/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const DA1_REPLY = /\x1b\[\?[\d;]*c/;

/** `http(s)://host/base` -> `ws(s)://host/base/ws/terminal/<id>?cols=&rows=&status=1`. */
export function terminalWsUrl(
  coordinatorUrl: string,
  sessionId: string,
  cols: number,
  rows: number,
): string {
  const u = new URL(coordinatorUrl.replace(/\/+$/, ""));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/ws/terminal/${encodeURIComponent(sessionId)}`;
  u.search = `?cols=${cols}&rows=${rows}&status=1`;
  u.hash = "";
  return u.toString();
}

export interface RawTerminalOptions {
  coordinatorUrl: string;
  credential: string | null;
  sessionId: string;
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
  const cols = Math.min(1000, Math.max(10, stdout.columns || 80));
  const rows = Math.min(500, Math.max(5, stdout.rows || 24));
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const token = validResumeToken(env.OSC7577_TOKEN) ? env.OSC7577_TOKEN : null;
  const resume = token && opts.resume ? opts.resume : null;
  const headers: Record<string, string> = {};
  if (opts.credential) headers.authorization = `Bearer ${opts.credential}`;

  return new Promise<RawTerminalResult>((resolve) => {
    const ws = new Impl(terminalWsUrl(opts.coordinatorUrl, opts.sessionId, cols, rows), {
      headers,
    });
    let opened = false;
    let done = false;
    let statusMode: "probing" | "on" | "off" =
      env.PIFI_PROGRAM_STATUS === "1" ? "on" : env.PIFI_PROGRAM_STATUS === "0" ? "off" : "probing";
    let probeTimer: NodeJS.Timeout | null = null;
    let status: ProgramStatus | null = null;
    let haveStatus = false;
    let written: string | null = null;

    const writeStatus = () => {
      if (statusMode !== "on" || !haveStatus) return;
      const key = JSON.stringify(status);
      if (key === written) return;
      written = key;
      stdout.write(programStatusSequence(status ?? { state: "clear" }));
    };
    const endProbe = (mode: "on" | "off") => {
      if (statusMode !== "probing") return;
      statusMode = mode;
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
      writeStatus();
    };

    const onInput = (chunk: Buffer | string) => {
      let buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (statusMode === "probing") {
        // The terminal's answers to our queries are not keystrokes for Pi.
        let text = buf.toString("latin1");
        const reply = STATUS_REPLY.exec(text);
        if (reply) {
          text = text.slice(0, reply.index) + text.slice(reply.index + reply[0].length);
          endProbe("on");
        }
        const da = DA1_REPLY.exec(text);
        if (da) {
          text = text.slice(0, da.index) + text.slice(da.index + da[0].length);
          endProbe("off");
        }
        buf = Buffer.from(text, "latin1");
        if (buf.length === 0) return;
      }
      const i = buf.indexOf(DETACH_KEY);
      if (i >= 0) {
        if (i > 0) send({ t: "in", d: buf.subarray(0, i).toString("base64") });
        finish({ reason: "detached" });
        return;
      }
      send({ t: "in", d: buf.toString("base64") });
    };
    const onResize = () => {
      send({
        t: "resize",
        cols: Math.min(1000, Math.max(10, stdout.columns || 80)),
        rows: Math.min(500, Math.max(5, stdout.rows || 24)),
      });
    };
    const send = (msg: unknown) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const finish = (result: RawTerminalResult) => {
      if (done) return;
      done = true;
      if (probeTimer) clearTimeout(probeTimer);
      stdin.off("data", onInput);
      stdout.off("resize", onResize);
      if (opened) {
        try {
          stdin.setRawMode?.(false);
        } catch {
          // not a TTY anymore
        }
        stdin.pause();
        if (statusMode === "on" && written !== null)
          stdout.write(programStatusSequence({ state: "clear" }));
        if (resume && token)
          stdout.write(
            resumeClearReport({ pid: process.pid, time: Math.floor(now() / 1000) }, token),
          );
        stdout.write(`${TERMINAL_RESET}\r\n`);
      }
      ws.removeAllListeners();
      ws.on("error", () => {});
      try {
        ws.close(1000, "detached");
      } catch {
        // not open
      }
      resolve(result);
    };

    ws.on("open", () => {
      opened = true;
      stdin.setRawMode?.(true);
      stdin.resume();
      stdin.on("data", onInput);
      stdout.on("resize", onResize);
      if (statusMode === "probing") {
        stdout.write(PROGRAM_STATUS_QUERY + DA1_QUERY);
        probeTimer = setTimeout(() => endProbe("off"), opts.probeTimeoutMs ?? 1000);
        probeTimer.unref?.();
      }
      if (resume && token) {
        const report = resumeReport(
          { pid: process.pid, time: Math.floor(now() / 1000), ...resume },
          token,
        );
        if (report) stdout.write(report);
      }
    });
    ws.on("message", (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const msg = TermServerToViewer.safeParse(json);
      if (!msg.success) return;
      if (msg.data.t === "out") stdout.write(Buffer.from(msg.data.d, "base64"));
      else if (msg.data.t === "status") {
        status = msg.data.status;
        haveStatus = true;
        writeStatus();
      } else if (msg.data.t === "closed") finish({ reason: "closed", message: msg.data.reason });
    });
    ws.on("unexpected-response", (_req, res) => {
      finish({
        reason: "closed",
        message:
          res.statusCode === 401
            ? "Not signed in to the coordinator (401)"
            : `The coordinator refused the terminal (HTTP ${res.statusCode})`,
      });
    });
    ws.on("error", (err) => {
      finish({ reason: "closed", message: `Cannot reach the coordinator: ${err.message}` });
    });
    ws.on("close", () => {
      finish({ reason: "closed", message: "Connection to the coordinator was lost" });
    });
  });
}
