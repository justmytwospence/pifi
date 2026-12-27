/**
 * PiFi terminal holder: one detached process per terminal session. It owns the pty in which
 * interactive Pi runs and a Unix socket with three kinds of connections, each opened with a JSON
 * hello line:
 *
 * - `{"role":"extension"}`: the PiFi extension inside Pi (the control channel's Pi side);
 * - `{"role":"control"}`: the host agent; records flow between it and the extension. While no
 *   host agent is attached, extension output is buffered, so a host-agent restart loses nothing;
 * - `{"role":"viewer","cols":C,"rows":R}`: a terminal client; `{t:"in"|"resize"}` in,
 *   `{t:"out"|"closed"}` out. A headless xterm keeps the screen to paint new viewers.
 *
 * Speaks OSC 7501: answers the support query, sends Pi's root report to the control as
 * `holder_program_status`, and keeps the sequences out of viewer output (viewers get PiFi's own
 * status from the coordinator).
 *
 * Config comes from `PIFI_HOLDER_CONFIG` (JSON). Spawned detached by `PiTerminalProcess`,
 * so it outlives the host agent.
 */
import { chmodSync, existsSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createOscFilter,
  PROGRAM_STATUS_OSC,
  PROGRAM_STATUS_REPLY,
  parseProgramStatusBody,
} from "@pifi/protocol/program-status";
import { LineSplitter } from "../bridge/lines.js";
import { ensureSpawnHelper } from "./spawn-helper.js";

const require = createRequire(import.meta.url);

export interface HolderConfig {
  socketPath: string;
  piBin: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** Several viewers: the smallest one sizes the pty (default), or the latest to report. */
  sizing?: "smallest" | "latest" | "owner";
}

/**
 * The part of node-pty the holder uses. node-pty is an optional dependency (it may be absent where
 * it cannot be built), so its types are not imported.
 */
interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}
interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): Pty;
}

const TERMINAL_REPORT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matches escape sequences
  /^(?:\x1b\[[?>]?[\d;]*[cnRtuy]|\x1b\[\d*;\d*\$y|\x1b\[\?[\d;]*\$y|\x1b\[[IO]|\x1b\[\?997;\d+n|\x1b\][\d;]+[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;

/** Input that is only a terminal's replies to queries (DA, DSR, CPR, DECRPM, focus, colors, XTVERSION): not typing. */
export function isTerminalReport(s: string): boolean {
  return TERMINAL_REPORT.test(s);
}

const MAX_BUFFER = 20_000;
const MAX_TO_EXTENSION = 1000;
/** Commands bound to the current control and extension: never buffered. */
const ATTACHMENT_COMMANDS = new Set([
  "enable_portable_ui",
  "answer_ui",
  "answer_status",
  "read_device_prompt",
]);
const EXTENSION_MISSING = "Pi's PiFi extension is not connected";
const EXIT_WAIT_MS = 5 * 60_000;

export const HOLDER_QUEUE_FULL =
  "Pi's PiFi extension is not connected and too many commands are waiting";

function signalName(signal: number): string {
  for (const [name, n] of Object.entries(constants.signals)) if (n === signal) return name;
  return String(signal);
}

function lineReader(socket: Socket, onLine: (line: string) => void): void {
  const lines = new LineSplitter(onLine);
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => lines.push(chunk));
}

function write(socket: Socket | null, line: string): void {
  if (!socket || socket.destroyed) return;
  try {
    socket.write(`${line}\n`);
  } catch {
    // closed meanwhile
  }
}

/** The last `n` non-empty lines of a terminal's active buffer (what Pi last showed). */
export function lastScreenLines(
  term: {
    buffer: {
      active: {
        length: number;
        getLine(i: number): { translateToString(trim?: boolean): string } | undefined;
      };
    };
  },
  n = 20,
): string[] {
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let i = buf.length - 1; i >= 0 && out.length < n; i--) {
    const text = buf.getLine(i)?.translateToString(true).trimEnd() ?? "";
    if (text.trim()) out.unshift(text);
  }
  return out;
}

export function runHolder(cfg: HolderConfig): void {
  ensureSpawnHelper(require);
  const pty = require("node-pty") as PtyModule;
  const { Terminal } = require("@xterm/headless") as typeof import("@xterm/headless");
  const { SerializeAddon } =
    require("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

  rmSync(cfg.socketPath, { force: true });

  let control: Socket | null = null;
  let extension: Socket | null = null;
  const viewers = new Set<Socket>();
  /** Who each viewer is (from its hello); ids `v1`, `v2`, ... */
  const viewerInfo = new Map<
    Socket,
    {
      id: string;
      clientId: string | null;
      paneId: string | null;
      machine: string | null;
      auto: boolean;
      passive: boolean;
      status: boolean;
    }
  >();
  let viewerSeq = 0;
  const buffer: string[] = [];
  const toExtension: string[] = [];
  let gap = false;
  /** What the extension reported on session_shutdown, kept for the exit file. */
  let shutdownInfo: { reason: string | null; signal: string | null } | null = null;
  let exitInfo: { code: number | null; signal: string | null } | null = null;
  /** The `holder_exit` line, with Pi's last screen lines, once Pi has exited. */
  let exitRecord: string | null = null;
  let shuttingDown = false;
  const exitPath = `${cfg.socketPath}.exit.json`;
  /** The socket, and the launch marker `pifi run` wrote beside it (see `launchMarkerPath`). */
  const removeSocket = () => {
    rmSync(cfg.socketPath, { force: true });
    rmSync(`${cfg.socketPath}.launch`, { force: true });
  };
  /** True once a control has been sent the exit record; until then it stays on disk. */
  let exitDelivered = false;

  const term = new Terminal({
    cols: cfg.cols,
    rows: cfg.rows,
    scrollback: 2000,
    allowProposedApi: true,
  });
  const serializer = new SerializeAddon();
  term.loadAddon(serializer as never);
  // Nobody attached: answer the terminal queries Pi sends (DA1, cursor position) ourselves.
  term.onData((d) => {
    if (viewers.size === 0 && proc && !exitInfo) proc.write(d);
  });

  let proc: Pty | null = null;
  let killRequested = false;

  /** Pi's latest OSC 7501 root report, as the line sent to the control (only the latest). */
  let statusLine: string | null = null;
  /** The root report as viewers asking for `status` get it (null when there is none). */
  let rootStatus: { state: string; kind?: string; app?: string; msg?: string } | null = null;
  const sendStatus = (v: Socket) => {
    write(v, JSON.stringify({ t: "status", status: rootStatus }));
  };
  let viewersLine: string | null = null;
  const sendViewers = () => {
    const list = [...viewers].flatMap((v) => {
      const i = viewerInfo.get(v);
      if (!i) return [];
      return [
        {
          id: i.id,
          clientId: i.clientId,
          paneId: i.paneId,
          machine: i.machine,
          auto: i.auto,
          leader: v === owner,
          passive: i.passive,
        },
      ];
    });
    const line = JSON.stringify({ type: "holder_viewers", viewers: list });
    if (line === viewersLine) return;
    viewersLine = line;
    if (control && !control.destroyed) write(control, line);
  };
  term.parser.registerOscHandler(PROGRAM_STATUS_OSC, (data) => {
    const report = parseProgramStatusBody(data);
    if (report === "query") {
      if (!exitInfo && proc) proc.write(PROGRAM_STATUS_REPLY);
    } else if (report) {
      const line = JSON.stringify({ type: "holder_program_status", root: report.root });
      if (line !== statusLine) {
        statusLine = line;
        rootStatus = report.root;
        for (const v of viewers) if (viewerInfo.get(v)?.status) sendStatus(v);
        if (control && !control.destroyed) write(control, line);
      }
    }
    return true;
  });
  const stripStatus = createOscFilter(PROGRAM_STATUS_OSC);

  const resize = (cols: number, rows: number) => {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2) return;
    if (exitInfo || !proc) return;
    try {
      proc.resize(cols, rows);
      term.resize(cols, rows);
    } catch {
      // the pty may be closing
    }
  };

  const sizes = new Map<Socket, { cols: number; rows: number }>();
  const ownerMode = (cfg.sizing ?? "owner") === "owner";
  /** Owner sizing: the active (non-passive) viewers in join order; the owner sizes the pty. */
  let owner: Socket | null = null;
  const active: Socket[] = [];
  const sendSizes = () => {
    if (viewers.size === 0) return;
    for (const v of viewers) {
      write(v, JSON.stringify({ t: "size", cols: term.cols, rows: term.rows, owner: v === owner }));
    }
  };
  const makeOwner = (socket: Socket) => {
    const i = active.indexOf(socket);
    if (i >= 0) active.splice(i, 1);
    active.push(socket);
    owner = socket;
    const z = sizes.get(socket);
    if (z) resize(z.cols, z.rows);
  };
  /** Size the pty for the attached viewers; `from` is the viewer that just reported. */
  const apply = (from?: Socket) => {
    if (ownerMode) {
      if (from && from === owner) {
        const z = sizes.get(from);
        if (z) resize(z.cols, z.rows);
      }
      return;
    }
    if (cfg.sizing === "latest") {
      const z = from ? sizes.get(from) : undefined;
      if (z) resize(z.cols, z.rows);
      return;
    }
    if (sizes.size === 0) return;
    let cols = Number.POSITIVE_INFINITY;
    let rows = Number.POSITIVE_INFINITY;
    for (const z of sizes.values()) {
      cols = Math.min(cols, z.cols);
      rows = Math.min(rows, z.rows);
    }
    resize(cols, rows);
  };
  const report = (socket: Socket, cols: number, rows: number) => {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2) return;
    sizes.set(socket, { cols, rows });
    apply(socket);
    sendSizes();
  };

  const toControl = (line: string) => {
    if (control && !control.destroyed) {
      write(control, line);
      return;
    }
    buffer.push(line);
    if (buffer.length > MAX_BUFFER) {
      buffer.shift();
      gap = true;
    }
  };

  const sendExtension = (line: string, rec: any) => {
    if (extension && !extension.destroyed) {
      write(extension, line);
      return;
    }
    // A dialog answer or a private read must never wait for a later extension.
    if (rec && typeof rec.id === "string" && ATTACHMENT_COMMANDS.has(rec.type)) {
      write(
        control,
        JSON.stringify({
          type: "response",
          id: rec.id,
          command: rec.type,
          success: false,
          error: EXTENSION_MISSING,
          holder: true,
        }),
      );
      return;
    }
    if (toExtension.length >= MAX_TO_EXTENSION) {
      // Reject the newest; the commands already accepted keep their FIFO order.
      if (
        rec &&
        typeof rec.id === "string" &&
        typeof rec.type === "string" &&
        rec.type !== "extension_ui_response"
      ) {
        write(
          control,
          JSON.stringify({
            type: "response",
            id: rec.id,
            command: rec.type,
            success: false,
            error: HOLDER_QUEUE_FULL,
            holder: true,
          }),
        );
      }
      return;
    }
    toExtension.push(line);
  };

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const v of viewers) v.end();
    try {
      server.close();
    } catch {
      // ignore
    }
    removeSocket();
    if (exitDelivered) rmSync(exitPath, { force: true });
    setTimeout(() => process.exit(0), 100).unref();
  };

  const onPiExit = (
    { exitCode, signal }: { exitCode: number | null; signal?: number },
    extra?: string[],
  ) => {
    // Refuse input at once; the record follows when the terminal has parsed Pi's last output.
    exitInfo = { code: exitCode ?? null, signal: signal ? signalName(signal) : null };
    term.write("", () => {
      const screen = extra ?? lastScreenLines(term);
      exitRecord = JSON.stringify({ type: "holder_exit", ...exitInfo, screen });
      try {
        writeFileSync(
          exitPath,
          JSON.stringify({
            ...exitInfo,
            screen,
            ...(shutdownInfo ? { shutdown: shutdownInfo } : {}),
            at: new Date().toISOString(),
          }),
          {
            mode: 0o600,
          },
        );
      } catch {
        // best effort
      }
      const closed = JSON.stringify({ t: "closed", reason: "Pi exited" });
      for (const v of viewers) {
        write(v, closed);
        v.end();
      }
      viewers.clear();
      viewerInfo.clear();
      sendViewers();
      if (control && !control.destroyed) {
        write(control, exitRecord);
        exitDelivered = true;
        setTimeout(shutdown, 1000).unref();
      } else {
        setTimeout(shutdown, killRequested ? 1000 : EXIT_WAIT_MS).unref();
      }
    });
  };

  /** Spawn Pi once the socket is listening, so the extension can always connect. */
  const startPi = () => {
    try {
      proc = pty.spawn(cfg.piBin, cfg.args, {
        name: "xterm-256color",
        cols: cfg.cols,
        rows: cfg.rows,
        cwd: cfg.cwd,
        env: cfg.env,
      });
    } catch (err) {
      process.stderr.write(
        `pifi holder: could not start ${cfg.piBin}: ${(err as Error).message}\n`,
      );
      onPiExit({ exitCode: null }, [`Could not start ${cfg.piBin}: ${(err as Error).message}`]);
      return;
    }
    const started = proc;
    started.onData((d: string) => {
      term.write(d);
      const shown = stripStatus(d);
      if (!shown || viewers.size === 0) return;
      const line = JSON.stringify({ t: "out", d: Buffer.from(shown, "utf8").toString("base64") });
      for (const v of viewers) write(v, line);
    });
    started.onExit(onPiExit);
    if (control && !control.destroyed) {
      write(control, JSON.stringify({ type: "holder_status", piPid: started.pid }));
    }
  };

  const server = createServer((socket) => {
    let role: "extension" | "control" | "viewer" | null = null;
    socket.on("error", () => {
      // peer went away
    });
    lineReader(socket, (line) => {
      if (role === null) {
        let hello: any;
        try {
          hello = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        if (hello?.role === "extension") {
          role = "extension";
          if (extension && extension !== socket) extension.destroy();
          extension = socket;
          for (const l of toExtension.splice(0)) write(socket, l);
        } else if (hello?.role === "control") {
          role = "control";
          if (control && control !== socket) control.destroy();
          control = socket;
          write(socket, JSON.stringify({ type: "holder_status", piPid: proc?.pid ?? null }));
          if (gap) {
            write(socket, JSON.stringify({ type: "holder_gap" }));
            gap = false;
          }
          for (const l of buffer.splice(0)) write(socket, l);
          if (statusLine) write(socket, statusLine);
          if (viewersLine) write(socket, viewersLine);
          if (exitRecord) {
            write(socket, exitRecord);
            exitDelivered = true;
            setTimeout(shutdown, 1000).unref();
          }
          if (extension && !extension.destroyed) {
            write(extension, JSON.stringify({ type: "control_attached" }));
          }
        } else if (hello?.role === "viewer") {
          role = "viewer";
          if (exitInfo) {
            write(socket, JSON.stringify({ t: "closed", reason: "Pi exited" }));
            socket.end();
            return;
          }
          viewers.add(socket);
          const hv = hello.viewer && typeof hello.viewer === "object" ? hello.viewer : {};
          const str = (x: unknown) => (typeof x === "string" && x !== "" ? x : null);
          viewerInfo.set(socket, {
            id: `v${++viewerSeq}`,
            clientId: str(hv.clientId),
            paneId: str(hv.paneId),
            machine: str(hv.machine),
            auto: hv.auto === true,
            passive: hello.passive === true,
            status: hello.status === true,
          });
          if (ownerMode && hello.passive !== true) {
            sizes.set(socket, { cols: Number(hello.cols), rows: Number(hello.rows) });
            // A view a mirror opened on its own (`auto`) does not take the size from a person's
            // terminal by attaching; it leads once it is typed in, or when nobody leads.
            if (hv.auto !== true || owner === null) makeOwner(socket);
          }
          report(socket, Number(hello.cols), Number(hello.rows));
          sendViewers();
          if (hello.status === true) sendStatus(socket);
          // Paint the current screen once the resize has been applied.
          setImmediate(() => {
            try {
              const screen = serializer.serialize();
              write(
                socket,
                JSON.stringify({ t: "out", d: Buffer.from(screen, "utf8").toString("base64") }),
              );
            } catch {
              // ignore
            }
          });
        } else {
          socket.destroy();
        }
        return;
      }
      if (role === "extension") {
        let rec: any = null;
        try {
          rec = JSON.parse(line);
        } catch {
          // forward as-is
        }
        if (rec?.type === "holder_keys") {
          if (!exitInfo && proc && typeof rec.data === "string") proc.write(rec.data);
          return;
        }
        if (rec?.type === "pi_shutdown") {
          shutdownInfo = {
            reason: typeof rec.reason === "string" ? rec.reason : null,
            signal: typeof rec.signal === "string" ? rec.signal : null,
          };
        }
        // Never keep their responses for a later control: a sign-in code is private, and an old
        // receipt must not answer a new request with the same id.
        if (
          rec?.type === "response" &&
          ATTACHMENT_COMMANDS.has(rec.command) &&
          (!control || control.destroyed)
        )
          return;
        toControl(line);
        return;
      }
      if (role === "control") {
        let rec: any = null;
        try {
          rec = JSON.parse(line);
        } catch {
          // forward as-is
        }
        if (rec?.type === "holder_kill") {
          try {
            proc?.kill(typeof rec.signal === "string" ? rec.signal : "SIGTERM");
          } catch {
            // already gone
          }
          return;
        }
        sendExtension(line, rec);
        return;
      }
      // viewer
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.t === "in" && typeof msg.d === "string") {
        if (!exitInfo && proc) proc.write(Buffer.from(msg.d, "base64").toString("utf8"));
        // Leader sizing: the last viewer to type sets the size.
        if (
          ownerMode &&
          owner !== socket &&
          viewerInfo.get(socket)?.passive === false &&
          !isTerminalReport(Buffer.from(msg.d, "base64").toString("utf8"))
        ) {
          makeOwner(socket);
          sendSizes();
          sendViewers();
        }
      } else if (msg?.t === "resize") {
        report(socket, Number(msg.cols), Number(msg.rows));
      } else if (msg?.t === "claim" && ownerMode) {
        makeOwner(socket);
        sendSizes();
        sendViewers();
      }
    });
    socket.on("close", () => {
      if (role === "viewer") {
        viewers.delete(socket);
        const ai = active.indexOf(socket);
        if (ai >= 0) active.splice(ai, 1);
        if (ownerMode && owner === socket) {
          owner = active.at(-1) ?? null;
          const z = owner ? sizes.get(owner) : undefined;
          if (z) resize(z.cols, z.rows);
        }
        if (sizes.delete(socket) && !ownerMode) apply();
        sendSizes();
        viewerInfo.delete(socket);
        sendViewers();
      } else if (role === "control" && control === socket) {
        control = null;
        if (extension && !extension.destroyed)
          write(extension, JSON.stringify({ type: "control_detached" }));
      } else if (role === "extension" && extension === socket) extension = null;
    });
  });

  server.on("error", (err) => {
    process.stderr.write(`pifi holder: cannot listen on ${cfg.socketPath}: ${err.message}\n`);
    process.exit(1);
  });
  // Listen with a restrictive umask, then spawn Pi with the original one.
  const oldMask = process.umask(0o077);
  server.listen(cfg.socketPath, () => {
    process.umask(oldMask);
    try {
      chmodSync(cfg.socketPath, 0o600);
    } catch {
      // best effort
    }
    startPi();
  });

  process.on("uncaughtException", (err) => {
    process.stderr.write(`pifi holder: ${err.stack ?? err.message}\n`);
    try {
      proc?.kill();
    } catch {
      // ignore
    }
    removeSocket();
    process.exit(1);
  });
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      killRequested = true;
      if (!proc) {
        removeSocket();
        process.exit(0);
      }
      try {
        proc.kill(sig);
      } catch {
        // ignore
      }
    });
  }
}

function isMain(): boolean {
  if (process.env.PIFI_HOLDER_CONFIG === undefined || !process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const raw = process.env.PIFI_HOLDER_CONFIG ?? "";
  delete process.env.PIFI_HOLDER_CONFIG;
  runHolder(JSON.parse(raw) as HolderConfig);
}
