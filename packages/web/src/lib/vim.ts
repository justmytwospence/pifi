/**
 * A small Vim editing engine for a plain-text draft. It is pure: the caller feeds it keys together
 * with the current text and selection and applies the text and selection it returns.
 *
 * Supported: Insert, Normal, Visual and Visual Line modes; counts; motions (h l j k w b e W B E
 * 0 ^ $ gg G f F t T ; , %); the operators d c y with motions, text objects and doubling; x X D C
 * Y s S r J ~ p P u Ctrl+r and `.`; one unnamed register. See docs/keyboard-shortcuts.md.
 */

export type VimMode = "normal" | "insert" | "visual" | "visual-line";

export interface VimOutput {
  handled: boolean;
  text: string;
  selStart: number;
  selEnd: number;
}

interface Snap {
  text: string;
  cursor: number;
}

interface Mot {
  to: number;
  linewise: boolean;
  inclusive: boolean;
}

interface Cmd {
  count: number | null;
  op: "d" | "c" | "y" | null;
  /** Main key: a motion, a command, "obj" for a text object, or the operator itself when doubled. */
  key: string;
  arg?: string;
  objKind?: "i" | "a";
  doubled?: boolean;
  keys: string[];
}

const MOTIONS = "hjklwbeWBE0^$G;,%";
const NORMAL_CMDS = "xXDCYsSJ~pPu.vViaIAoO";
const VISUAL_CMDS = "odxcsy~JvV";

const isBlank = (c: string | undefined) => c === " " || c === "\t";
const isSpace = (c: string | undefined) => isBlank(c) || c === "\n";
const isWordChar = (c: string) => /[\p{L}\p{N}_]/u.test(c);
const charClass = (c: string | undefined, big: boolean): 0 | 1 | 2 =>
  c === undefined || isSpace(c) ? 0 : big || isWordChar(c) ? 1 : 2;

const lineStart = (t: string, p: number) => (p <= 0 ? 0 : t.lastIndexOf("\n", p - 1) + 1);
const lineEnd = (t: string, p: number) => {
  const i = t.indexOf("\n", p);
  return i < 0 ? t.length : i;
};
function lineStarts(t: string): number[] {
  const out = [0];
  for (let i = 0; i < t.length; i++) if (t[i] === "\n") out.push(i + 1);
  return out;
}
function lineIndexOf(starts: number[], p: number): number {
  let li = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i]! <= p) li = i;
  return li;
}
function firstNonBlank(t: string, p: number): number {
  const ls = lineStart(t, p);
  const le = lineEnd(t, p);
  let j = ls;
  while (j < le && isBlank(t[j])) j++;
  return j < le ? j : Math.max(ls, le - 1);
}
function clampNormal(t: string, p: number): number {
  p = Math.max(0, Math.min(p, t.length));
  const ls = lineStart(t, p);
  const le = lineEnd(t, p);
  return p >= le && le > ls ? le - 1 : p;
}

function wordFwd(t: string, p: number, big: boolean): number {
  const len = t.length;
  if (p >= len) return len;
  let i = p;
  const c = charClass(t[i], big);
  if (c !== 0) while (i < len && charClass(t[i], big) === c) i++;
  else i++;
  while (i < len && isSpace(t[i])) {
    if (t[i] === "\n" && (i === 0 || t[i - 1] === "\n")) break;
    i++;
  }
  return i;
}
function wordBack(t: string, p: number, big: boolean): number {
  if (p <= 0) return 0;
  let i = p - 1;
  while (i > 0 && isSpace(t[i])) {
    if (t[i] === "\n" && t[i - 1] === "\n") break;
    i--;
  }
  if (isSpace(t[i])) return i;
  const c = charClass(t[i], big);
  while (i > 0 && charClass(t[i - 1], big) === c) i--;
  return i;
}
function wordEnd(t: string, p: number, big: boolean): number {
  const len = t.length;
  let i = p + 1;
  while (i < len && isSpace(t[i])) i++;
  if (i >= len) return Math.max(0, len - 1);
  const c = charClass(t[i], big);
  while (i + 1 < len && charClass(t[i + 1], big) === c) i++;
  return i;
}
function runEnd(t: string, p: number, big: boolean): number {
  const c = charClass(t[p], big);
  while (p + 1 < t.length && t[p + 1] !== "\n" && charClass(t[p + 1], big) === c) p++;
  return p;
}

function wordObject(t: string, p: number, kind: "i" | "a", big: boolean): [number, number] | null {
  const ls = lineStart(t, p);
  const le = lineEnd(t, p);
  if (p >= le) return null;
  const c = charClass(t[p], big);
  let a = p;
  let b = p + 1;
  while (a > ls && charClass(t[a - 1], big) === c) a--;
  while (b < le && charClass(t[b], big) === c) b++;
  if (kind === "i") return [a, b];
  if (c !== 0) {
    let e = b;
    while (e < le && isBlank(t[e])) e++;
    if (e > b) return [a, e];
    let s = a;
    while (s > ls && isBlank(t[s - 1])) s--;
    return [s, b];
  }
  let e = b;
  if (e < le) {
    const c2 = charClass(t[e], big);
    while (e < le && charClass(t[e], big) === c2) e++;
  }
  return [a, e];
}

function quoteObject(t: string, p: number, kind: "i" | "a", q: string): [number, number] | null {
  const ls = lineStart(t, p);
  const le = lineEnd(t, p);
  const idx: number[] = [];
  for (let i = ls; i < le; i++) if (t[i] === q && t[i - 1] !== "\\") idx.push(i);
  for (let k = 0; k + 1 < idx.length; k += 2) {
    const s = idx[k]!;
    const e = idx[k + 1]!;
    if (p > e) continue;
    if (kind === "i") return [s + 1, e];
    let end = e + 1;
    while (end < le && isBlank(t[end])) end++;
    if (end > e + 1) return [s, end];
    let start = s;
    while (start > ls && isBlank(t[start - 1])) start--;
    return [start, e + 1];
  }
  return null;
}

function bracketObject(
  t: string,
  p: number,
  kind: "i" | "a",
  open: string,
  close: string,
): [number, number] | null {
  let s = -1;
  if (t[p] === open) s = p;
  else {
    let depth = 0;
    for (let i = t[p] === close ? p - 1 : p; i >= 0; i--) {
      if (t[i] === close) depth++;
      else if (t[i] === open) {
        if (depth === 0) {
          s = i;
          break;
        }
        depth--;
      }
    }
  }
  if (s < 0) return null;
  let depth = 0;
  let e = -1;
  for (let i = s + 1; i < t.length; i++) {
    if (t[i] === open) depth++;
    else if (t[i] === close) {
      if (depth === 0) {
        e = i;
        break;
      }
      depth--;
    }
  }
  if (e < 0) return null;
  return kind === "i" ? [s + 1, e] : [s, e + 1];
}

const BRACKETS: Record<string, [string, string]> = {
  "(": ["(", ")"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[", "]"],
  "]": ["[", "]"],
  "{": ["{", "}"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["<", ">"],
  ">": ["<", ">"],
};

function objectRange(t: string, p: number, kind: "i" | "a", ch: string): [number, number] | null {
  if (ch === "w" || ch === "W") return wordObject(t, p, kind, ch === "W");
  if (ch === '"' || ch === "'" || ch === "`") return quoteObject(t, p, kind, ch);
  const br = BRACKETS[ch];
  return br ? bracketObject(t, p, kind, br[0], br[1]) : null;
}

function matchBracket(t: string, p: number): number | null {
  const le = lineEnd(t, p);
  let i = p;
  while (i < le && !"()[]{}".includes(t[i]!)) i++;
  if (i >= le) return null;
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const ch = t[i]!;
  if (pairs[ch]) {
    const close = pairs[ch]!;
    let depth = 0;
    for (let j = i + 1; j < t.length; j++) {
      if (t[j] === ch) depth++;
      else if (t[j] === close) {
        if (depth === 0) return j;
        depth--;
      }
    }
    return null;
  }
  const open = Object.keys(pairs).find((k) => pairs[k] === ch)!;
  let depth = 0;
  for (let j = i - 1; j >= 0; j--) {
    if (t[j] === ch) depth++;
    else if (t[j] === open) {
      if (depth === 0) return j;
      depth--;
    }
  }
  return null;
}

type Parse = Cmd | "incomplete" | "invalid";

function parse(keys: string[], visual: boolean): Parse {
  let i = 0;
  const digit = (k: string | undefined) => k !== undefined && /^[0-9]$/.test(k);
  const readCount = (): number | null => {
    if (keys[i] !== undefined && /^[1-9]$/.test(keys[i]!)) {
      let s = "";
      while (i < keys.length && digit(keys[i])) s += keys[i++];
      return Number.parseInt(s, 10);
    }
    return null;
  };
  const combine = (a: number | null, b: number | null) =>
    a !== null && b !== null ? a * b : (a ?? b);
  const motion = (): { key: string; arg?: string } | "incomplete" | "invalid" => {
    const k = keys[i];
    if (k === undefined) return "incomplete";
    i++;
    if (k === "g") {
      const k2 = keys[i];
      if (k2 === undefined) return "incomplete";
      i++;
      return k2 === "g" ? { key: "gg" } : "invalid";
    }
    if ("fFtT".includes(k)) {
      const arg = keys[i];
      if (arg === undefined) return "incomplete";
      i++;
      return { key: k, arg };
    }
    return MOTIONS.includes(k) ? { key: k } : "invalid";
  };

  const c1 = readCount();
  const k = keys[i];
  if (k === undefined) return "incomplete";
  i++;
  if (!visual && (k === "d" || k === "c" || k === "y")) {
    const c2 = readCount();
    const nk = keys[i];
    if (nk === undefined) return "incomplete";
    const count = combine(c1, c2);
    if (nk === k) {
      i++;
      return { count, op: k, key: k, doubled: true, keys: keys.slice(0, i) };
    }
    if (nk === "i" || nk === "a") {
      i++;
      const ch = keys[i];
      if (ch === undefined) return "incomplete";
      i++;
      return { count, op: k, key: "obj", objKind: nk, arg: ch, keys: keys.slice(0, i) };
    }
    const m = motion();
    if (typeof m === "string") return m;
    return { count, op: k, key: m.key, arg: m.arg, keys: keys.slice(0, i) };
  }
  if (visual && (k === "i" || k === "a")) {
    const ch = keys[i];
    if (ch === undefined) return "incomplete";
    i++;
    return { count: c1, op: null, key: "obj", objKind: k, arg: ch, keys: keys.slice(0, i) };
  }
  if (k === "g" || "fFtT".includes(k)) {
    i--;
    const m = motion();
    if (typeof m === "string") return m;
    return { count: c1, op: null, key: m.key, arg: m.arg, keys: keys.slice(0, i) };
  }
  if (k === "r" && !visual) {
    const arg = keys[i];
    if (arg === undefined) return "incomplete";
    i++;
    return { count: c1, op: null, key: "r", arg, keys: keys.slice(0, i) };
  }
  const valid = MOTIONS + (visual ? VISUAL_CMDS : NORMAL_CMDS);
  if (!valid.includes(k)) return "invalid";
  return { count: c1, op: null, key: k, keys: keys.slice(0, i) };
}

const REPEATABLE = "xXsSDCr~JpPiaIAoO";

export class VimEngine {
  mode: VimMode = "insert";
  private text = "";
  private cur = 0;
  private anchor = 0;
  private want = 0;
  private lastCur = -1;
  private pending: string[] = [];
  private register = { text: "", linewise: false };
  private undoStack: Snap[] = [];
  private redoStack: Snap[] = [];
  private lastFind: { kind: string; ch: string } | null = null;
  private lastChange: { keys: string[]; inserted: string | null } | null = null;
  private recording: string[] | null = null;
  private insertStart = 0;
  private insertFresh = false;
  private snapped = false;
  private replaying = false;

  /** Selection that draws a block cursor at `cursor`. */
  static block(text: string, cursor: number): [number, number] {
    return cursor < text.length && text[cursor] !== "\n" ? [cursor, cursor + 1] : [cursor, cursor];
  }

  enterInsert(): void {
    this.mode = "insert";
    this.pending = [];
  }

  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  feed(key: string, ctrl: boolean, text: string, selStart: number, selEnd: number): VimOutput {
    this.text = text;
    const esc = key === "Escape" || (ctrl && key === "[");
    const pass = (): VimOutput => ({ handled: false, text, selStart, selEnd });

    if (this.mode === "insert") {
      if (!esc) return pass();
      this.cur = Math.max(0, Math.min(selStart, text.length));
      this.escapeInsert();
      return this.out(true);
    }
    if (this.mode === "normal") {
      const c = clampNormal(text, selStart);
      if (c !== this.lastCur) this.want = c - lineStart(text, c);
      this.cur = c;
    } else {
      this.cur = clampNormal(text, this.cur);
      this.anchor = clampNormal(text, this.anchor);
    }

    if (esc) {
      if (this.mode === "normal") {
        if (this.pending.length === 0) return pass();
        this.pending = [];
        return this.out(true);
      }
      if (this.pending.length) this.pending = [];
      else this.mode = "normal";
      return this.out(true);
    }
    if (ctrl) {
      if (key !== "r") return pass();
      const n = /^[0-9]+$/.test(this.pending.join("")) ? Number(this.pending.join("")) || 1 : 1;
      this.pending = [];
      this.snapped = false;
      this.redo(n);
      this.finish("");
      return this.out(true);
    }
    if (key.length !== 1) return pass();
    this.runKey(key);
    return this.out(true);
  }

  // --- internals ---------------------------------------------------------------------------

  private out(handled: boolean): VimOutput {
    const t = this.text;
    let s: number;
    let e: number;
    if (this.mode === "insert") s = e = this.cur;
    else if (this.mode === "normal") [s, e] = VimEngine.block(t, this.cur);
    else {
      const lo = Math.min(this.anchor, this.cur);
      const hi = Math.max(this.anchor, this.cur);
      if (this.mode === "visual") {
        s = lo;
        e = Math.min(hi + 1, t.length);
      } else {
        s = lineStart(t, lo);
        e = lineEnd(t, hi);
      }
    }
    this.lastCur = this.cur;
    return { handled, text: t, selStart: s, selEnd: e };
  }

  private finish(key: string): void {
    if (this.mode === "normal") {
      this.cur = clampNormal(this.text, this.cur);
      if (key === "$") this.want = Number.POSITIVE_INFINITY;
      else if (key !== "j" && key !== "k") this.want = this.cur - lineStart(this.text, this.cur);
    } else if (this.mode !== "insert") {
      this.cur = clampNormal(this.text, this.cur);
      this.anchor = clampNormal(this.text, this.anchor);
    }
  }

  private runKey(key: string): void {
    this.pending.push(key);
    const visual = this.mode === "visual" || this.mode === "visual-line";
    const res = parse(this.pending, visual);
    if (res === "incomplete") return;
    this.pending = [];
    if (res === "invalid") return;
    this.snapped = false;
    const orig = res.keys;
    const ok = this.execute(res);
    if (ok && !visual && !this.replaying) {
      const repeatable = res.op === "d" || res.op === "c" || REPEATABLE.includes(res.key);
      const aliasRepeatable = orig.length > 0 && REPEATABLE.includes(orig[orig.length - 1]!);
      if (repeatable || aliasRepeatable) {
        if (this.mode === "insert") this.recording = orig;
        else this.lastChange = { keys: orig, inserted: null };
      }
    }
    this.finish(res.key === "obj" ? "" : res.key);
  }

  private snap(): void {
    if (this.snapped) return;
    this.snapped = true;
    this.undoStack.push({ text: this.text, cursor: this.cur });
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  private replace(a: number, b: number, s: string): void {
    if (a === b && !s) return;
    this.snap();
    this.text = this.text.slice(0, a) + s + this.text.slice(b);
  }

  private beginInsert(): void {
    const had = this.snapped;
    this.snap();
    this.insertFresh = !had;
    this.mode = "insert";
    this.insertStart = this.cur;
  }

  private escapeInsert(): void {
    const cur = this.cur;
    const inserted = cur >= this.insertStart ? this.text.slice(this.insertStart, cur) : "";
    const top = this.undoStack[this.undoStack.length - 1];
    if (this.insertFresh && top && top.text === this.text) this.undoStack.pop();
    if (!this.replaying && this.recording) {
      this.lastChange = { keys: this.recording, inserted };
      this.recording = null;
    }
    const ls = lineStart(this.text, cur);
    this.cur = clampNormal(this.text, cur > ls ? cur - 1 : cur);
    this.want = this.cur - lineStart(this.text, this.cur);
    this.mode = "normal";
    this.pending = [];
  }

  private undo(n: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.undoStack.pop();
      if (!s) break;
      this.redoStack.push({ text: this.text, cursor: this.cur });
      this.text = s.text;
      this.cur = s.cursor;
    }
    this.mode = "normal";
  }

  private redo(n: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.redoStack.pop();
      if (!s) break;
      this.undoStack.push({ text: this.text, cursor: this.cur });
      this.text = s.text;
      this.cur = s.cursor;
    }
    this.mode = "normal";
  }

  private replay(): boolean {
    const lc = this.lastChange;
    if (!lc) return false;
    this.replaying = true;
    for (const k of lc.keys) this.runKey(k);
    if (this.mode === "insert") {
      if (lc.inserted) {
        this.text = this.text.slice(0, this.cur) + lc.inserted + this.text.slice(this.cur);
        this.cur += lc.inserted.length;
      }
      this.escapeInsert();
    }
    this.replaying = false;
    return true;
  }

  private motion(cmd: Cmd, op: boolean): Mot | null {
    const t = this.text;
    const p = this.cur;
    const n = cmd.count ?? 1;
    const ls = lineStart(t, p);
    const le = lineEnd(t, p);
    const excl = (to: number): Mot => ({ to, linewise: false, inclusive: false });
    switch (cmd.key) {
      case "h":
        return excl(Math.max(ls, p - n));
      case "l":
        return excl(op ? Math.min(p + n, le) : Math.min(p + n, Math.max(ls, le - 1)));
      case "j":
      case "k": {
        const starts = lineStarts(t);
        const li = lineIndexOf(starts, p);
        const last = starts.length - 1;
        let ti: number;
        if (cmd.key === "j") {
          if (li === last) return null;
          ti = Math.min(li + n, last);
        } else {
          if (li === 0) return null;
          ti = Math.max(li - n, 0);
        }
        const s = starts[ti]!;
        const e = lineEnd(t, s);
        const col = Math.min(this.want, Math.max(0, e - s - 1));
        return { to: s + col, linewise: true, inclusive: false };
      }
      case "w":
      case "W": {
        const big = cmd.key === "W";
        let to = p;
        for (let i = 0; i < n; i++) {
          let next = wordFwd(t, to, big);
          if (op && i === n - 1 && t.slice(to, next).includes("\n")) next = lineEnd(t, to);
          to = next;
        }
        return excl(to);
      }
      case "b":
      case "B": {
        let to = p;
        for (let i = 0; i < n; i++) to = wordBack(t, to, cmd.key === "B");
        return excl(to);
      }
      case "e":
      case "E": {
        let to = p;
        for (let i = 0; i < n; i++) to = wordEnd(t, to, cmd.key === "E");
        return { to, linewise: false, inclusive: true };
      }
      case "0":
        return excl(ls);
      case "^":
        return excl(firstNonBlank(t, p));
      case "$": {
        const starts = lineStarts(t);
        const li = Math.min(lineIndexOf(starts, p) + n - 1, starts.length - 1);
        const s = starts[li]!;
        const e = lineEnd(t, s);
        return { to: Math.max(s, e - 1), linewise: false, inclusive: true };
      }
      case "G":
      case "gg": {
        const starts = lineStarts(t);
        const last = starts.length - 1;
        const li =
          cmd.count === null ? (cmd.key === "G" ? last : 0) : Math.min(cmd.count - 1, last);
        return { to: firstNonBlank(t, starts[li]!), linewise: true, inclusive: false };
      }
      case "f":
      case "F":
      case "t":
      case "T":
      case ";":
      case ",": {
        let kind: string = cmd.key;
        let ch = cmd.arg ?? "";
        let repeat = false;
        if (cmd.key === ";" || cmd.key === ",") {
          if (!this.lastFind) return null;
          kind = this.lastFind.kind;
          ch = this.lastFind.ch;
          repeat = true;
          if (cmd.key === ",") kind = { f: "F", F: "f", t: "T", T: "t" }[kind]!;
        } else this.lastFind = { kind, ch };
        const forward = kind === "f" || kind === "t";
        let last = -1;
        if (forward) {
          let from = p + 1 + (kind === "t" && repeat ? 1 : 0);
          for (let i = 0; i < n; i++) {
            const idx = t.indexOf(ch, from);
            if (idx < 0 || idx >= le) return null;
            last = idx;
            from = idx + 1;
          }
          return { to: kind === "f" ? last : last - 1, linewise: false, inclusive: true };
        }
        let from = p - 1 - (kind === "T" && repeat ? 1 : 0);
        for (let i = 0; i < n; i++) {
          if (from < ls) return null;
          const idx = t.lastIndexOf(ch, from);
          if (idx < ls) return null;
          last = idx;
          from = idx - 1;
        }
        return excl(kind === "F" ? last : last + 1);
      }
      case "%": {
        const m = matchBracket(t, p);
        return m === null ? null : { to: m, linewise: false, inclusive: true };
      }
    }
    return null;
  }

  private applyOp(op: "d" | "c" | "y", a: number, b: number, linewise: boolean): boolean {
    const t = this.text;
    if (linewise) {
      this.register = { text: t.slice(a, b), linewise: true };
      if (op === "y") {
        if (a < lineStart(t, this.cur)) this.cur = a;
        return true;
      }
      if (op === "d") {
        const len = t.length;
        let from = a;
        let to = b;
        if (b < len) to = b + 1;
        else if (a > 0) from = a - 1;
        this.replace(from, to, "");
        const nt = this.text;
        this.cur =
          b < len
            ? firstNonBlank(nt, Math.min(a, nt.length))
            : a > 0
              ? firstNonBlank(nt, lineStart(nt, a - 1))
              : 0;
        return true;
      }
      this.replace(a, b, "");
      this.cur = a;
      this.beginInsert();
      return true;
    }
    if (a < b) {
      this.register = { text: t.slice(a, b), linewise: false };
      if (op === "y") {
        this.cur = a;
        return true;
      }
      this.replace(a, b, "");
    }
    this.cur = a;
    if (op === "c") this.beginInsert();
    return true;
  }

  private paste(after: boolean, n: number): boolean {
    const reg = this.register;
    if (!reg.text && !reg.linewise) return false;
    const t = this.text;
    if (reg.linewise) {
      const body = Array(n).fill(reg.text).join("\n");
      if (after) {
        const le = lineEnd(t, this.cur);
        this.replace(le, le, `\n${body}`);
        this.cur = le + 1;
      } else {
        const ls = lineStart(t, this.cur);
        this.replace(ls, ls, `${body}\n`);
        this.cur = ls;
      }
      this.cur = firstNonBlank(this.text, this.cur);
      return true;
    }
    const body = reg.text.repeat(n);
    const at =
      after && t.length > 0 && this.cur < t.length && t[this.cur] !== "\n"
        ? this.cur + 1
        : this.cur;
    this.replace(at, at, body);
    this.cur = body.includes("\n") ? at : at + body.length - 1;
    return true;
  }

  private join(from: number, count: number): void {
    this.cur = from;
    for (let i = 0; i < Math.max(count, 2) - 1; i++) {
      const t = this.text;
      const le = lineEnd(t, this.cur);
      if (le >= t.length) break;
      let j = le + 1;
      while (isBlank(t[j])) j++;
      const ls = lineStart(t, le);
      const needSpace =
        le > ls && !isSpace(t[le - 1]) && t[j] !== ")" && j < t.length && t[j] !== "\n";
      this.replace(le, j, needSpace ? " " : "");
      this.cur = le;
    }
  }

  private toggleCase(a: number, b: number): void {
    const t = this.text;
    const s = t
      .slice(a, b)
      .split("")
      .map((c) => (c.toLowerCase() === c ? c.toUpperCase() : c.toLowerCase()))
      .join("");
    this.replace(a, b, s);
  }

  private execute(input: Cmd): boolean {
    if (this.mode === "visual" || this.mode === "visual-line") return this.executeVisual(input);
    let cmd = input;
    const alias: Record<string, Partial<Cmd>> = {
      x: { op: "d", key: "l" },
      X: { op: "d", key: "h" },
      s: { op: "c", key: "l" },
      S: { op: "c", key: "c", doubled: true },
      D: { op: "d", key: "$" },
      C: { op: "c", key: "$" },
      Y: { op: "y", key: "y", doubled: true },
    };
    if (!cmd.op && alias[cmd.key]) cmd = { ...cmd, ...alias[cmd.key] } as Cmd;
    const t = this.text;
    const n = cmd.count ?? 1;

    if (cmd.op) return this.runOp(cmd);

    switch (cmd.key) {
      case "i":
        this.beginInsert();
        return true;
      case "a":
        if (t.length && this.cur < t.length && t[this.cur] !== "\n") this.cur++;
        this.beginInsert();
        return true;
      case "I": {
        const ls = lineStart(t, this.cur);
        const le = lineEnd(t, this.cur);
        let j = ls;
        while (j < le && isBlank(t[j])) j++;
        this.cur = j;
        this.beginInsert();
        return true;
      }
      case "A":
        this.cur = lineEnd(t, this.cur);
        this.beginInsert();
        return true;
      case "o": {
        const le = lineEnd(t, this.cur);
        this.replace(le, le, "\n");
        this.cur = le + 1;
        this.beginInsert();
        return true;
      }
      case "O": {
        const ls = lineStart(t, this.cur);
        this.replace(ls, ls, "\n");
        this.cur = ls;
        this.beginInsert();
        return true;
      }
      case "r": {
        const le = lineEnd(t, this.cur);
        if (this.cur + n > le) return false;
        this.replace(this.cur, this.cur + n, (cmd.arg ?? "").repeat(n));
        this.cur += n - 1;
        return true;
      }
      case "~": {
        const le = lineEnd(t, this.cur);
        const end = Math.min(this.cur + n, le);
        this.toggleCase(this.cur, end);
        this.cur = end;
        return true;
      }
      case "J":
        this.join(this.cur, n);
        return true;
      case "p":
        return this.paste(true, n);
      case "P":
        return this.paste(false, n);
      case "u":
        this.undo(n);
        return true;
      case ".":
        return this.replay();
      case "v":
        this.mode = "visual";
        this.anchor = this.cur;
        return true;
      case "V":
        this.mode = "visual-line";
        this.anchor = this.cur;
        return true;
    }
    const m = this.motion(cmd, false);
    if (!m) return false;
    this.cur = m.to;
    return true;
  }

  private runOp(cmd: Cmd): boolean {
    const t = this.text;
    const p = this.cur;
    const n = cmd.count ?? 1;
    const op = cmd.op as "d" | "c" | "y";
    let a: number;
    let b: number;
    let linewise = false;
    if (cmd.doubled) {
      const starts = lineStarts(t);
      const li = lineIndexOf(starts, p);
      const endLi = Math.min(li + n - 1, starts.length - 1);
      a = starts[li]!;
      b = lineEnd(t, starts[endLi]!);
      linewise = true;
    } else if (cmd.key === "obj") {
      const r = objectRange(t, p, cmd.objKind!, cmd.arg!);
      if (!r) return false;
      [a, b] = r;
    } else {
      let m: Mot | null;
      if (op === "c" && (cmd.key === "w" || cmd.key === "W") && p < t.length && !isSpace(t[p])) {
        const big = cmd.key === "W";
        let to = runEnd(t, p, big);
        for (let i = 0; i < n - 1; i++) to = wordEnd(t, to, big);
        m = { to, linewise: false, inclusive: true };
      } else m = this.motion(cmd, true);
      if (!m) return false;
      if (m.linewise) {
        a = lineStart(t, Math.min(p, m.to));
        b = lineEnd(t, Math.max(p, m.to));
        linewise = true;
      } else if (m.to < p) {
        a = m.to;
        b = p;
      } else {
        a = p;
        b = m.inclusive
          ? m.to >= t.length || t[m.to] === "\n"
            ? Math.min(m.to, t.length)
            : m.to + 1
          : m.to;
      }
    }
    return this.applyOp(op, a, b, linewise);
  }

  private executeVisual(cmd: Cmd): boolean {
    const t = this.text;
    const linewise = this.mode === "visual-line";
    const lo = Math.min(this.anchor, this.cur);
    const hi = Math.max(this.anchor, this.cur);
    const a = linewise ? lineStart(t, lo) : lo;
    const b = linewise ? lineEnd(t, hi) : Math.min(hi + 1, t.length);
    switch (cmd.key) {
      case "o":
        [this.anchor, this.cur] = [this.cur, this.anchor];
        return true;
      case "v":
        if (this.mode === "visual") {
          this.mode = "normal";
          this.cur = Math.min(this.cur, Math.max(0, t.length - 1));
        } else this.mode = "visual";
        return true;
      case "V":
        if (this.mode === "visual-line") this.mode = "normal";
        else this.mode = "visual-line";
        return true;
      case "obj": {
        const r = objectRange(t, this.cur, cmd.objKind!, cmd.arg!);
        if (!r || r[1] <= r[0]) return false;
        this.anchor = r[0];
        this.cur = r[1] - 1;
        return true;
      }
      case "d":
      case "x":
        this.mode = "normal";
        return this.applyOp("d", a, b, linewise);
      case "y":
        this.mode = "normal";
        this.applyOp("y", a, b, linewise);
        if (!linewise) this.cur = a;
        return true;
      case "c":
      case "s":
        this.mode = "normal";
        return this.applyOp("c", a, b, linewise);
      case "~":
        this.mode = "normal";
        this.toggleCase(a, b);
        this.cur = a;
        return true;
      case "J": {
        this.mode = "normal";
        const starts = lineStarts(t);
        const lines = lineIndexOf(starts, hi) - lineIndexOf(starts, lo) + 1;
        this.join(lineStart(t, lo), lines);
        return true;
      }
    }
    const m = this.motion(cmd, false);
    if (!m) return false;
    this.cur = m.to;
    return true;
  }
}
