import { describe, expect, it } from "vitest";
import { VimEngine } from "../src/lib/vim";

/** Drives the engine like a textarea would. `cursor` is where Normal mode starts. */
class Sim {
  e = new VimEngine();
  text: string;
  start: number;
  end: number;
  lastHandled = true;
  constructor(text: string, cursor = 0) {
    this.text = text;
    this.start = this.end = cursor;
    const back = cursor > 0 && text[cursor - 1] !== "\n" ? 1 : 0;
    this.start = this.end = cursor + back;
    this.key("Escape");
  }
  key(k: string, ctrl = false) {
    const o = this.e.feed(k, ctrl, this.text, this.start, this.end);
    this.lastHandled = o.handled;
    this.text = o.text;
    this.start = o.selStart;
    this.end = o.selEnd;
    return o;
  }
  keys(s: string) {
    for (const m of s.matchAll(/<Esc>|<C-r>|<BS>|./g)) {
      if (m[0] === "<Esc>") this.key("Escape");
      else if (m[0] === "<C-r>") this.key("r", true);
      else if (m[0] === "<BS>") this.key("h");
      else this.key(m[0]);
    }
    return this;
  }
  /** Type into Insert mode. */
  type(s: string) {
    this.text = this.text.slice(0, this.start) + s + this.text.slice(this.end);
    this.start = this.end = this.start + s.length;
    return this;
  }
  get cursor() {
    return this.start;
  }
  get mode() {
    return this.e.mode;
  }
}
const run = (text: string, cursor: number, keys: string) => new Sim(text, cursor).keys(keys);

describe("motions", () => {
  it("w b e", () => {
    const t = "foo.bar baz";
    expect(run(t, 0, "w").cursor).toBe(3);
    expect(run(t, 0, "ww").cursor).toBe(4);
    expect(run(t, 0, "3w").cursor).toBe(8);
    expect(run(t, 8, "b").cursor).toBe(4);
    expect(run(t, 8, "bb").cursor).toBe(3);
    expect(run(t, 0, "e").cursor).toBe(2);
    expect(run(t, 2, "e").cursor).toBe(3);
  });
  it("W B E", () => {
    const t = "foo.bar baz";
    expect(run(t, 0, "W").cursor).toBe(8);
    expect(run(t, 8, "B").cursor).toBe(0);
    expect(run(t, 0, "E").cursor).toBe(6);
  });
  it("w stops at an empty line", () => {
    expect(run("a\n\nb", 0, "w").cursor).toBe(2);
    expect(run("a\n\nb", 0, "ww").cursor).toBe(3);
  });
  it("0 ^ $", () => {
    const t = "  hello world";
    expect(run(t, 5, "0").cursor).toBe(0);
    expect(run(t, 5, "^").cursor).toBe(2);
    expect(run(t, 0, "$").cursor).toBe(12);
  });
  it("h l clamp to the line", () => {
    expect(run("abc\ndef", 1, "10l").cursor).toBe(2);
    expect(run("abc\ndef", 1, "10h").cursor).toBe(0);
  });
  it("j k keep the desired column", () => {
    const t = "abcdef\nab\nabcdef";
    expect(run(t, 4, "j").cursor).toBe(8);
    expect(run(t, 4, "jj").cursor).toBe(14);
    expect(run(t, 4, "jjk").cursor).toBe(8);
    expect(run(t, 4, "$j").cursor).toBe(8);
    expect(run(t, 4, "k").cursor).toBe(4);
    expect(run(t, 4, "k").lastHandled).toBe(true);
  });
  it("gg G and counted G", () => {
    const t = "one\ntwo\nthree";
    expect(run(t, 5, "gg").cursor).toBe(0);
    expect(run(t, 0, "G").cursor).toBe(8);
    expect(run(t, 0, "2G").cursor).toBe(4);
  });
  it("f t F T ; ,", () => {
    const t = "a-b-c-d";
    expect(run(t, 0, "f-").cursor).toBe(1);
    expect(run(t, 0, "2f-").cursor).toBe(3);
    expect(run(t, 0, "t-").cursor).toBe(0);
    expect(run(t, 0, "f-;").cursor).toBe(3);
    expect(run(t, 0, "f-;,").cursor).toBe(1);
    expect(run(t, 6, "F-").cursor).toBe(5);
    expect(run(t, 6, "T-").cursor).toBe(6);
    expect(run(t, 0, "t-;").cursor).toBe(2);
  });
  it("%", () => {
    expect(run("f(a(b)c)", 1, "%").cursor).toBe(7);
    expect(run("f(a(b)c)", 7, "%").cursor).toBe(1);
    expect(run("f(a(b)c)", 0, "%").cursor).toBe(7);
  });
});

describe("operators", () => {
  it("dw", () => {
    expect(run("foo bar baz", 0, "dw").text).toBe("bar baz");
    expect(run("foo bar baz", 0, "2dw").text).toBe("baz");
    expect(run("foo bar baz", 8, "dw").text).toBe("foo bar ");
    expect(run("foo\nbar", 0, "dw").text).toBe("\nbar");
  });
  it("cw acts like ce", () => {
    const s = run("foo bar", 0, "cw");
    expect(s.text).toBe(" bar");
    expect(s.mode).toBe("insert");
    expect(run("a b", 0, "cw").text).toBe(" b");
  });
  it("d$ and D", () => {
    expect(run("foo bar", 4, "d$").text).toBe("foo ");
    expect(run("foo bar", 4, "D").text).toBe("foo ");
    expect(run("foo bar", 3, "C").mode).toBe("insert");
  });
  it("dd and counts", () => {
    expect(run("a\nb\nc", 2, "dd").text).toBe("a\nc");
    expect(run("a\nb\nc", 0, "2dd").text).toBe("c");
    expect(run("a\nb\nc", 4, "dd").text).toBe("a\nb");
    expect(run("a\nb\nc", 4, "dd").cursor).toBe(2);
    expect(run("only", 0, "dd").text).toBe("");
  });
  it("yy p and yy P", () => {
    expect(run("a\nb", 0, "yyp").text).toBe("a\na\nb");
    expect(run("a\nb", 2, "yyP").text).toBe("a\nb\nb");
    expect(run("a\nb", 0, "yyjp").text).toBe("a\nb\na");
    expect(run("a\nb", 0, "yy2p").text).toBe("a\na\na\nb");
  });
  it("dj dk dgg dG", () => {
    expect(run("a\nb\nc", 0, "dj").text).toBe("c");
    expect(run("a\nb\nc", 2, "dk").text).toBe("c");
    expect(run("a\nb\nc", 2, "dgg").text).toBe("c");
    expect(run("a\nb\nc", 2, "dG").text).toBe("a");
  });
  it("x X r ~", () => {
    expect(run("abcd", 1, "x").text).toBe("acd");
    expect(run("abcd", 1, "2x").text).toBe("ad");
    expect(run("abcd", 1, "X").text).toBe("bcd");
    expect(run("abcd", 1, "rx").text).toBe("axcd");
    expect(run("abcd", 1, "2rx").text).toBe("axxd");
    expect(run("abcd", 1, "5rx").text).toBe("abcd");
    expect(run("abCd", 1, "3~").text).toBe("aBcD");
    expect(run("abCd", 1, "3~").cursor).toBe(3);
  });
  it("s and S", () => {
    const s = run("abc", 1, "s");
    expect(s.text).toBe("ac");
    expect(s.mode).toBe("insert");
    const l = run("ab\ncd", 0, "S");
    expect(l.text).toBe("\ncd");
    expect(l.mode).toBe("insert");
  });
  it("J joins lines", () => {
    expect(run("a\n  b", 0, "J").text).toBe("a b");
    expect(run("a\nb\nc", 0, "3J").text).toBe("a b c");
    expect(run("a\n)", 0, "J").text).toBe("a)");
  });
  it("yw then p pastes after the cursor", () => {
    expect(run("foo bar", 0, "ywP").text).toBe("foo foo bar");
    expect(run("ab", 0, "ylp").text).toBe("aab");
  });
});

describe("text objects", () => {
  it("iw aw", () => {
    expect(run("foo bar baz", 5, "diw").text).toBe("foo  baz");
    expect(run("foo bar baz", 5, "daw").text).toBe("foo baz");
    expect(run("foo bar", 5, "daw").text).toBe("foo");
    expect(run("foo bar", 5, "ciw").mode).toBe("insert");
  });
  it("quotes", () => {
    const t = 'say "hi there" now';
    expect(run(t, 7, 'ci"').text).toBe('say "" now');
    expect(run(t, 0, 'di"').text).toBe('say "" now');
    expect(run(t, 7, 'da"').text).toBe("say now");
  });
  it("brackets", () => {
    expect(run("f(a(b)c)", 4, "da(").text).toBe("f(ac)");
    expect(run("f(a(b)c)", 4, "dib").text).toBe("f(a()c)");
    expect(run("x {a b} y", 4, "yi{P").text).toBe("x {a ba b} y");
    expect(run("f(a)", 0, "di(").text).toBe("f(a)");
  });
});

describe("insert entry", () => {
  it("i a I A o O", () => {
    expect(run("  ab", 3, "i").cursor).toBe(3);
    expect(run("  ab", 3, "a").cursor).toBe(4);
    expect(run("  ab", 3, "I").cursor).toBe(2);
    expect(run("  ab", 2, "A").cursor).toBe(4);
    const o = run("ab\ncd", 0, "o");
    expect(o.text).toBe("ab\n\ncd");
    expect(o.cursor).toBe(3);
    expect(o.mode).toBe("insert");
    const O = run("ab\ncd", 3, "O");
    expect(O.text).toBe("ab\n\ncd");
    expect(O.cursor).toBe(3);
  });
  it("Escape steps left", () => {
    const s = run("abc", 1, "a").type("XY");
    s.keys("<Esc>");
    expect(s.text).toBe("abXYc");
    expect(s.cursor).toBe(3);
    expect(s.mode).toBe("normal");
  });
});

describe("visual", () => {
  it("v w d", () => {
    expect(run("foo bar baz", 0, "vwd").text).toBe("ar baz");
    expect(run("foo bar", 0, "ved").text).toBe(" bar");
  });
  it("V j d", () => {
    expect(run("a\nb\nc", 0, "Vjd").text).toBe("c");
    expect(run("a\nb\nc", 2, "Vd").text).toBe("a\nc");
  });
  it("y then P", () => {
    expect(run("abc", 0, "vly$p").text).toBe("abcab");
    expect(run("abc", 0, "vlyP").text).toBe("ababc");
  });
  it("o swaps ends", () => {
    const s = run("abcd", 1, "vl");
    expect([s.start, s.end]).toEqual([1, 3]);
    s.keys("oh");
    expect([s.start, s.end]).toEqual([0, 3]);
  });
  it("selection shows the range, Esc leaves", () => {
    const s = run("abcd", 1, "vl");
    expect(s.mode).toBe("visual");
    s.keys("<Esc>");
    expect(s.mode).toBe("normal");
    expect(s.cursor).toBe(2);
    expect(run("abc", 0, "v<Esc>").mode).toBe("normal");
  });
  it("text objects, ~ and c", () => {
    expect(run("foo bar", 4, "viwd").text).toBe("foo ");
    expect(run("abc", 0, "vl~").text).toBe("ABc");
    const c = run("abc", 0, "vlc");
    expect(c.text).toBe("c");
    expect(c.mode).toBe("insert");
  });
  it("J joins the selection", () => {
    expect(run("a\nb\nc", 0, "VjjJ").text).toBe("a b c");
  });
});

describe("undo and redo", () => {
  it("u and Ctrl+r", () => {
    expect(run("foo bar", 0, "dwu").text).toBe("foo bar");
    expect(run("foo bar", 0, "dwu<C-r>").text).toBe("bar");
    expect(run("a b c", 0, "dwdwuu").text).toBe("a b c");
    expect(run("a b c", 0, "dwdw2u").text).toBe("a b c");
  });
  it("an insert session is one undo step", () => {
    const s = run("foo bar", 0, "cw").type("hello");
    s.keys("<Esc>");
    expect(s.text).toBe("hello bar");
    s.keys("u");
    expect(s.text).toBe("foo bar");
  });
  it("an insert that changed nothing adds no step", () => {
    const s = run("abc", 0, "x");
    s.keys("i<Esc>u");
    expect(s.text).toBe("abc");
  });
  it("retyping the deleted text still undoes the change", () => {
    const s = run("foo bar", 0, "cw").type("foo");
    s.keys("<Esc>u");
    expect(s.text).toBe("foo bar");
  });
});

describe("dot repeat", () => {
  it("repeats deletes", () => {
    expect(run("a b c d", 0, "dw.").text).toBe("c d");
    expect(run("abcdef", 0, "3x.").text).toBe("");
  });
  it("repeats a change with its typed text", () => {
    const s = run("foo bar baz", 0, "cw").type("X");
    s.keys("<Esc>w.");
    expect(s.text).toBe("X X baz");
  });
  it("repeats an append", () => {
    const s = run("ab\ncd", 0, "A").type("!");
    s.keys("<Esc>j.");
    expect(s.text).toBe("ab!\ncd!");
  });
  it("is one undo step", () => {
    const s = run("a b c", 0, "dw.");
    s.keys("u");
    expect(s.text).toBe("b c");
  });
});

describe("pass-through", () => {
  it("Escape in Normal is not handled", () => {
    const s = run("abc", 0, "");
    s.key("Escape");
    expect(s.lastHandled).toBe(false);
  });
  it("Escape cancels a pending command", () => {
    const s = run("abc", 0, "d");
    s.key("Escape");
    expect(s.lastHandled).toBe(true);
    s.keys("l");
    expect(s.text).toBe("abc");
  });
  it("other Ctrl keys and unknown keys", () => {
    const s = run("abc", 0, "");
    s.key("a", true);
    expect(s.lastHandled).toBe(false);
    s.key("Q");
    expect(s.lastHandled).toBe(true);
    expect(s.text).toBe("abc");
    s.key("Home");
    expect(s.lastHandled).toBe(false);
  });
  it("Insert only handles Escape", () => {
    const e = new VimEngine();
    expect(e.feed("a", false, "x", 1, 1).handled).toBe(false);
    expect(e.feed("Escape", false, "x", 1, 1).handled).toBe(true);
    expect(e.mode).toBe("normal");
  });
  it("Ctrl+[ acts as Escape", () => {
    const e = new VimEngine();
    expect(e.feed("[", true, "xy", 2, 2).handled).toBe(true);
    expect(e.mode).toBe("normal");
  });
});

describe("block", () => {
  it("selects the character under the cursor", () => {
    expect(VimEngine.block("abc", 1)).toEqual([1, 2]);
    expect(VimEngine.block("a\nb", 1)).toEqual([1, 1]);
    expect(VimEngine.block("abc", 3)).toEqual([3, 3]);
    expect(VimEngine.block("", 0)).toEqual([0, 0]);
  });
});
