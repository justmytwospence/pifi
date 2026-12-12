/**
 * OSC 7501, the Program Status Protocol (https://www.superlogical.com/rex/docs/build/program-status),
 * at PiFi's terminal edges: the holder reads Pi's reports, and `pifi tui` writes PiFi's session
 * state to the terminal it runs in. Only the root record is used. PiFi's own model stays its own.
 *
 * It imports nothing: the terminal holder (one process per session) bundles only this file.
 */
declare const atob: (s: string) => string;
declare const btoa: (s: string) => string;
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new (
  label?: string,
  opts?: { fatal?: boolean },
) => { decode(b: Uint8Array): string };

export const PROGRAM_STATUS_OSC = 7501;
export const BLOCKED_KINDS = ["permission", "question", "auth"] as const;
export type BlockedKind = (typeof BLOCKED_KINDS)[number];
export const PROGRAM_STATES = ["idle", "working", "done", "blocked", "error"] as const;
export type ProgramState = (typeof PROGRAM_STATES)[number];
export interface ProgramStatus {
  state: ProgramState;
  kind?: BlockedKind;
  app?: string;
  msg?: string;
}
/** Feature detection query; a supporting terminal replies with the same body. */
export const PROGRAM_STATUS_QUERY = "\x1b]7501;?\x1b\\";
export const PROGRAM_STATUS_REPLY = "\x1b]7501;?\x1b\\";

/** Longest body: 4096 bytes for the whole sequence, less `ESC ] 7501 ;` and `ESC \`. */
const MAX_BODY_BYTES = 4085;
const MAX_KEY_BYTES = 16;
const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
/** PiFi shortens messages it keeps (the spec lets terminals do so). */
const MSG_CLIP = 300;
const KEY = /^[a-z]+$/;
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/;
const APP = /^[A-Za-z0-9_.+-]{1,32}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the spec refuses control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the spec refuses control characters
const CONTROL_ALL = /[\u0000-\u001f\u007f-\u009f]/g;
/** Direction overrides and invisible formatting, disarmed before text is shown outside the grid. */
const INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

export function clipText(s: string, max = MSG_CLIP): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function decodeMsg(value: string): string | null {
  if (value.length > MAX_MSG_ENCODED) return null;
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length > MAX_MSG_DECODED) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (CONTROL.test(text)) return null;
  return text.replace(INVISIBLE, "");
}

function encodeMsg(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * The body of one report (the text between `7501;` and the terminator): `"query"` for the
 * support query, `{root: null}` for `state=clear`, the root record, or null when the report is
 * ignored or discarded. Reports for child records (`id=`) are ignored.
 */
export function parseProgramStatusBody(
  body: string,
): { root: ProgramStatus | null } | "query" | null {
  if (body === "?") return "query";
  if (utf8Bytes(body) > MAX_BODY_BYTES) return null;
  const pairs = new Map<string, string>();
  for (const raw of body.split(":")) {
    const eq = raw.indexOf("=");
    if (eq < 0) continue;
    const key = raw.slice(0, eq).trim();
    const value = raw.slice(eq + 1).trim();
    if (!key) continue;
    if (utf8Bytes(key) > MAX_KEY_BYTES) return null;
    if (!KEY.test(key) || !VALUE.test(value)) continue;
    pairs.set(key, value);
  }
  if (pairs.has("id")) return null;
  const state = pairs.get("state");
  if (state === "clear") return { root: null };
  if (!state || !(PROGRAM_STATES as readonly string[]).includes(state)) return null;
  const out: ProgramStatus = { state: state as ProgramState };
  const kind = pairs.get("kind");
  if (state === "blocked" && kind && (BLOCKED_KINDS as readonly string[]).includes(kind)) {
    out.kind = kind as BlockedKind;
  }
  const app = pairs.get("app");
  if (app && APP.test(app)) out.app = app;
  const msg = pairs.get("msg");
  if (msg !== undefined) {
    const text = decodeMsg(msg);
    if (text === null) return null;
    const clipped = clipText(text.trim());
    if (clipped) out.msg = clipped;
  }
  return { root: out };
}

/** One report as an OSC sequence (ended with `ESC \`). */
export function programStatusSequence(s: ProgramStatus | { state: "clear" }): string {
  const pairs = [`state=${s.state}`];
  if (s.state !== "clear") {
    if (s.state === "blocked" && s.kind) pairs.push(`kind=${s.kind}`);
    if (s.app && APP.test(s.app)) pairs.push(`app=${s.app}`);
    const msg = (s.msg ?? "").replace(CONTROL_ALL, " ").trim();
    if (msg) pairs.push(`msg=${encodeMsg(msg)}`);
  }
  return `\x1b]7501;${pairs.join(":")}\x1b\\`;
}

/** The terminal's answer to `PROGRAM_STATUS_QUERY` (later revisions may add pairs after `?`). */
export function isProgramStatusReply(seq: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  return /^\x1b\]7501;\?[^\x07\x1b]*(?:\x07|\x1b\\)$/.test(seq);
}

const MAX_DROPPED = 8192;

/**
 * A streaming filter that removes every complete OSC `ident` sequence (ended with BEL or
 * `ESC \`) from terminal output and passes everything else through, across chunk boundaries.
 */
export function createOscFilter(ident: number): (chunk: string) => string {
  const open = `\x1b]${ident};`;
  let held = "";
  let inside = false;
  let dropped = 0;
  return (chunk: string) => {
    const s = held + chunk;
    held = "";
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (inside) {
        let j = i;
        while (j < s.length && s[j] !== "\x07" && s[j] !== "\x1b") j++;
        dropped += j - i;
        if (dropped > MAX_DROPPED) {
          inside = false;
          i = j;
          continue;
        }
        if (j >= s.length) {
          i = j;
          break;
        }
        if (s[j] === "\x07") {
          inside = false;
          i = j + 1;
          continue;
        }
        if (j + 1 >= s.length) {
          // Maybe the start of `ESC \`: look again with the next chunk.
          held = "\x1b";
          break;
        }
        if (s[j + 1] === "\\") {
          inside = false;
          i = j + 2;
          continue;
        }
        // ESC followed by anything else cancels the OSC; that ESC passes on.
        inside = false;
        i = j;
        continue;
      }
      const k = s.indexOf("\x1b", i);
      if (k < 0) {
        out += s.slice(i);
        break;
      }
      out += s.slice(i, k);
      const rest = s.slice(k, k + open.length);
      if (rest === open) {
        inside = true;
        dropped = 0;
        i = k + open.length;
        continue;
      }
      if (k + rest.length === s.length && open.startsWith(rest)) {
        held = rest;
        break;
      }
      out += "\x1b";
      i = k + 1;
    }
    return out;
  };
}

const LIVE = ["starting", "idle", "running", "waiting_input"];

function firstLine(s: string | null | undefined): string | undefined {
  const line = s?.trim().split("\n")[0]?.trim();
  return line ? clipText(line) : undefined;
}

function withMsg(s: ProgramStatus, msg: string | null | undefined): ProgramStatus {
  const m = firstLine(msg);
  return m ? { ...s, msg: m } : s;
}

/**
 * What a terminal showing a session should report: PiFi's session state as one 7501 root record,
 * or null when Pi is not running.
 */
export function terminalProgramStatus(
  s: {
    title: string;
    runtime: string;
    runtimeDetail?: string | null;
    compacting?: boolean | null;
    unreadSince?: string | null;
    terminalWait?: { kind: BlockedKind; message: string | null } | null;
    runError?: string | null;
  },
  question: string | null,
): ProgramStatus | null {
  if (s.runtime === "failed") return withMsg({ state: "error", app: "pi" }, s.runtimeDetail);
  if (!LIVE.includes(s.runtime)) return null;
  if (s.runtime === "waiting_input")
    return withMsg({ state: "blocked", kind: "question", app: "pi" }, question);
  if (s.terminalWait)
    return withMsg(
      { state: "blocked", kind: s.terminalWait.kind, app: "pi" },
      s.terminalWait.message,
    );
  if (s.runtime === "starting" || s.runtime === "running" || s.compacting)
    return withMsg({ state: "working", app: "pi" }, s.title);
  if (s.runError) return withMsg({ state: "error", app: "pi" }, s.runError);
  if (s.unreadSince) return withMsg({ state: "done", app: "pi" }, s.title);
  return { state: "idle", app: "pi" };
}
