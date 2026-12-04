/** Key chords in Pi's syntax (`ctrl+shift+x`, `alt+enter`) and the events that match them. */

export interface KeyChord {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

const NAMED = new Set([
  "enter",
  "escape",
  "tab",
  "space",
  "backspace",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const PUNCT = new Set(["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/"]);

/** A shifted symbol written alone means shift plus its key. */
const SHIFTED: Record<string, string> = {
  "?": "/",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  "~": "`",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
};

const CODE_PUNCT: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
};

const KEY_NAMES: Record<string, string> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  PageUp: "pageup",
  PageDown: "pagedown",
  Escape: "escape",
  Enter: "enter",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Home: "home",
  End: "end",
};

function validKey(key: string): boolean {
  return /^[a-z0-9]$/.test(key) || NAMED.has(key) || PUNCT.has(key);
}

/** Parse a Pi key spec. `mod` is Cmd on a Mac and Ctrl elsewhere. Null when it is not a key. */
export function parseChord(spec: string, mac: boolean): KeyChord | null {
  const lower = spec.trim().toLowerCase();
  if (!lower) return null;
  // The key is everything after the last "+", unless the spec ends in "+" itself.
  let parts: string[];
  if (lower === "+") parts = ["+"];
  else if (lower.endsWith("++")) parts = [...lower.slice(0, -2).split("+"), "+"];
  else parts = lower.split("+");
  let key = parts.pop() ?? "";
  const chord: KeyChord = { ctrl: false, alt: false, shift: false, meta: false, key: "" };
  for (const m of parts) {
    if (m === "ctrl") chord.ctrl = true;
    else if (m === "alt") chord.alt = true;
    else if (m === "shift") chord.shift = true;
    else if (m === "meta" || m === "super") chord.meta = true;
    else if (m === "mod") {
      if (mac) chord.meta = true;
      else chord.ctrl = true;
    } else return null;
  }
  if (key === "esc") key = "escape";
  if (key === "return") key = "enter";
  if (key === "pageup" || key === "pagedown") key = key.toLowerCase();
  const shifted = SHIFTED[key];
  if (shifted) {
    chord.shift = true;
    key = shifted;
  }
  if (!validKey(key)) return null;
  chord.key = key;
  return chord;
}

/** The chord an event is, from the physical key for letters, digits and punctuation. */
export function eventChord(e: {
  code?: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): KeyChord {
  let key: string;
  if (e.code?.startsWith("Key")) key = e.code.slice(3).toLowerCase();
  else if (e.code?.startsWith("Digit")) key = e.code.slice(5);
  else if (e.code && CODE_PUNCT[e.code]) key = CODE_PUNCT[e.code]!;
  else if (e.key === " ") key = "space";
  else key = KEY_NAMES[e.key] ?? e.key.toLowerCase();
  return { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, key };
}

/** A stable string for a chord: `ctrl+alt+shift+meta+key`. */
export function chordId(c: KeyChord): string {
  return [c.ctrl && "ctrl", c.alt && "alt", c.shift && "shift", c.meta && "meta", c.key]
    .filter(Boolean)
    .join("+");
}

const MAC_KEYS: Record<string, string> = {
  enter: "↵",
  space: "Space",
  escape: "Esc",
  tab: "Tab",
  backspace: "⌫",
  delete: "⌦",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  pageup: "PgUp",
  pagedown: "PgDn",
  home: "Home",
  end: "End",
};
const PLAIN_KEYS: Record<string, string> = {
  enter: "Enter",
  space: "Space",
  escape: "Esc",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
};

/** Show a chord: symbols on a Mac, `Ctrl+Alt+K` elsewhere. */
export function formatChord(c: KeyChord, mac: boolean): string {
  if (mac) {
    const key = MAC_KEYS[c.key] ?? c.key.toUpperCase();
    return `${c.ctrl ? "⌃" : ""}${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${c.meta ? "⌘" : ""}${key}`;
  }
  const key = PLAIN_KEYS[c.key] ?? c.key.toUpperCase();
  return [c.ctrl && "Ctrl", c.alt && "Alt", c.shift && "Shift", c.meta && "Meta", key]
    .filter(Boolean)
    .join("+");
}

/**
 * Parse a normal-mode sequence such as `g g`, `G`, `space`, `ctrl+d` into tokens. A token is a
 * single printable character (case-sensitive, as `KeyboardEvent.key`), `space`, or a chord with
 * ctrl, alt or meta (stored as its chord id).
 */
export function parseSequence(spec: string, mac: boolean): string[] | null {
  const words = spec.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const out: string[] = [];
  for (const w of words) {
    if (w === "space") out.push("space");
    else if ([...w].length === 1) out.push(w);
    else {
      const c = parseChord(w, mac);
      if (!c || !(c.ctrl || c.alt || c.meta)) return null;
      out.push(chordId(c));
    }
  }
  return out;
}

/** The token for a normal-mode key event (see `parseSequence`). */
export function eventToken(e: KeyboardEvent): string {
  if (e.ctrlKey || e.altKey || e.metaKey) return chordId(eventChord(e));
  if (e.key === " ") return "space";
  return e.key;
}
