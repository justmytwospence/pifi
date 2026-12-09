/* biome-ignore-all lint/suspicious/noControlCharactersInRegex: terminal escape sequences are the input here */
/**
 * Terminal evidence for the Time page: whether the terminal has focus (xterm focus reports, mode
 * 1004) and when the user is typing or scrolling in it. Only counts and times leave the process,
 * never what was typed. It imports nothing: the bridge scripts run outside the workspace.
 */
export const FOCUS_ON = "\x1b[?1004h";
export const FOCUS_OFF = "\x1b[?1004l";
export const FOCUS_IN = "\x1b[I";
export const FOCUS_OUT = "\x1b[O";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export interface ChunkState {
  inPaste: boolean;
}

export interface Classified {
  /** The last focus report in the chunk. */
  focus?: "in" | "out";
  /** Anything else in the chunk is real input (keys, clicks, wheel). */
  input: boolean;
  /** The input is only mouse wheel scrolling. */
  wheelOnly: boolean;
}

const SGR_MOUSE = /\x1b\[<(\d+);\d+;\d+[Mm]/g;

/** What one raw stdin chunk says: the last focus report in it, and whether the rest is input. */
export function classify(chunk: string, state: ChunkState): Classified {
  let rest = chunk;
  if (state.inPaste) {
    const end = rest.indexOf(PASTE_END);
    if (end < 0) return { input: false, wheelOnly: false };
    rest = rest.slice(end + PASTE_END.length);
    state.inPaste = false;
  }
  let out = "";
  for (;;) {
    const start = rest.indexOf(PASTE_START);
    if (start < 0) {
      out += rest;
      break;
    }
    out += rest.slice(0, start);
    const end = rest.indexOf(PASTE_END, start + PASTE_START.length);
    if (end < 0) {
      state.inPaste = true;
      break;
    }
    rest = rest.slice(end + PASTE_END.length);
  }
  let focus: "in" | "out" | undefined;
  out = out.replace(/\x1b\[([IO])/g, (_m, c: string) => {
    focus = c === "I" ? "in" : "out";
    return "";
  });
  out = out
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[PX^_][\s\S]*?\x1b\\/g, "")
    .replace(/\x1b\[\?[\d;]*\$?[cnuy]/g, "")
    .replace(/\x1b\[\d+(?:;\d+)*t/g, "")
    .replace(SGR_MOUSE, (m, b: string) => {
      const n = Number(b);
      return (n & 32) !== 0 && (n & 3) === 3 ? "" : m;
    });
  const input = out.length > 0;
  const wheelOnly =
    input &&
    out.replace(SGR_MOUSE, (m, b: string) => ((Number(b) & 64) !== 0 ? "" : m)).length === 0;
  return { focus, input, wheelOnly };
}

export type EvidenceEvent =
  | { k: "focus"; at: number; focused: boolean }
  | { k: "active"; from: number; to: number; inputs: number; scrolls: number };

/** A burst of input stays open while inputs are no more than this far apart. */
const BURST_GAP_MS = 15_000;
/** A burst is split after this long so a long session of typing is reported as it goes. */
const BURST_MAX_MS = 60_000;
const FRAME_MAX = 64;

export function terminalEvidence(opts: {
  send(frame: object): void;
  now?: () => number;
  every?: (fn: () => void, ms: number) => { stop(): void };
}): { onData(chunk: string | Buffer): void; flush(): void; stop(): void } {
  const now = opts.now ?? Date.now;
  const state: ChunkState = { inPaste: false };
  let burst: { from: number; to: number; inputs: number; scrolls: number } | null = null;
  const queue: EvidenceEvent[] = [];
  /** The last focus reported, so stopping can close a focused stretch. */
  let focused = false;

  const closeBurst = () => {
    if (burst) queue.push({ k: "active", ...burst });
    burst = null;
  };
  const send = () => {
    while (queue.length > 0) {
      const events = queue.splice(0, FRAME_MAX);
      try {
        opts.send({ type: "evidence", v: 1, events });
      } catch {
        // never throw into Pi
      }
    }
  };
  const tick = () => {
    const t = now();
    if (burst && t - burst.to > BURST_GAP_MS) closeBurst();
    else if (burst && t - burst.from >= BURST_MAX_MS) {
      queue.push({ k: "active", ...burst });
      burst = { from: burst.to, to: burst.to, inputs: 0, scrolls: 0 };
    }
    send();
  };
  const timer = (
    opts.every ??
    ((fn, ms) => {
      const h = setInterval(fn, ms);
      h.unref?.();
      return { stop: () => clearInterval(h) };
    })
  )(tick, BURST_GAP_MS);

  return {
    onData(chunk) {
      try {
        const c = classify(typeof chunk === "string" ? chunk : chunk.toString("utf8"), state);
        const t = now();
        if (c.focus) {
          closeBurst();
          focused = c.focus === "in";
          queue.push({ k: "focus", at: t, focused });
          send();
        }
        if (c.input) {
          if (burst && t - burst.to > BURST_GAP_MS) closeBurst();
          if (!burst) burst = { from: t, to: t, inputs: 0, scrolls: 0 };
          burst.to = t;
          burst.inputs += 1;
          if (c.wheelOnly) burst.scrolls += 1;
        }
      } catch {
        // never throw into Pi
      }
    },
    flush() {
      closeBurst();
      send();
    },
    stop() {
      timer.stop();
      closeBurst();
      // Nothing reports focus after this: a focused stretch ends here, not never.
      if (focused) {
        focused = false;
        queue.push({ k: "focus", at: now(), focused: false });
      }
      send();
    },
  };
}
