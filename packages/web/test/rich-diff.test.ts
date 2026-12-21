import { describe, expect, it } from "vitest";
import { type DiffLine, parseUnifiedDiff } from "../src/components/intent/diff";
import { formatReviewFollowUp } from "../src/drafts";
import {
  changeMarks,
  diffLineKey,
  diffstatBlocks,
  expandGap,
  gapsOf,
  hunksOf,
  type PlaceableComment,
  placeReviewComments,
  segments,
  sideOf,
  sideTexts,
  splitRows,
  unifiedRows,
  wordDiff,
} from "../src/features/code/richDiff";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,4 +3,5 @@ function one() {
 c3
-old two
+new two
+extra
 c5
@@ -20 +21,2 @@ function two() {
-gone
+kept
+more
`;

const file = () => parseUnifiedDiff(PATCH)[0]!;

describe("hunksOf", () => {
  it("reads starts, counts and context, and drops the git header", () => {
    const hunks = hunksOf(file());
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({
      oldStart: 3,
      oldCount: 4,
      newStart: 3,
      newCount: 5,
      context: "function one() {",
    });
    expect(hunks[1]).toMatchObject({ oldStart: 20, oldCount: 1, newStart: 21, newCount: 2 });
    expect(hunks[0]!.lines.every((l) => l.kind !== "meta")).toBe(true);
    expect(hunks[0]!.lines.map((l) => l.kind)).toEqual(["context", "del", "add", "add", "context"]);
  });
});

describe("gapsOf", () => {
  it("has a leading, a between and a trailing gap", () => {
    const gaps = gapsOf(hunksOf(file()), 40);
    expect(gaps.map((g) => [g.id, g.newStart, g.count, g.offset])).toEqual([
      ["gap:0", 1, 2, 0],
      // The first hunk ends after new line 7; the second starts at new line 21 (old 20).
      ["gap:1", 8, 13, -1],
      ["gap:2", 23, 18, -2],
    ]);
    expect(gaps[0]!.header).toContain("@@ -3,4 +3,5 @@");
    expect(gaps[2]!.header).toBeNull();
  });

  it("leaves the trailing gap open when the file length is unknown", () => {
    const gaps = gapsOf(hunksOf(file()), null);
    expect(gaps.at(-1)!.count).toBeNull();
  });

  it("handles a pure deletion hunk (+4,0)", () => {
    const f = parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -5,2 +4,0 @@\n-a\n-b\n")[0]!;
    const gaps = gapsOf(hunksOf(f), 10);
    expect(gaps[0]).toMatchObject({ newStart: 1, count: 4, offset: 0 });
    expect(gaps[1]).toMatchObject({ newStart: 5, count: 6, offset: 2 });
  });

  it("is empty without hunks", () => {
    expect(gapsOf([], 10)).toEqual([]);
  });
});

describe("expandGap", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  it("numbers the lines on both sides", () => {
    const out = expandGap(
      { id: "g", newStart: 3, offset: -1, count: 2, header: null, context: "" },
      lines,
    );
    expect(out.map((l) => [l.text, l.newLine, l.oldLine, l.kind])).toEqual([
      ["line 3", 3, 2, "context"],
      ["line 4", 4, 3, "context"],
    ]);
  });
  it("stops at the end of the file", () => {
    const out = expandGap(
      { id: "g", newStart: 9, offset: 0, count: null, header: null, context: "" },
      lines,
    );
    expect(out.map((l) => l.newLine)).toEqual([9, 10]);
    const clipped = expandGap(
      { id: "g", newStart: 9, offset: 0, count: 5, header: null, context: "" },
      lines,
    );
    expect(clipped).toHaveLength(2);
  });
});

describe("wordDiff", () => {
  it("returns nothing for equal lines", () => {
    expect(wordDiff("same", "same")).toEqual({ a: null, b: null });
  });
  it("finds the changed middle", () => {
    expect(wordDiff("foo(a, b)", "foo(a, c)")).toEqual({ a: [7, 8], b: [7, 8] });
  });
  it("widens to whole words", () => {
    expect(wordDiff("x = fooBar;", "x = fooBaz;")).toEqual({ a: [4, 10], b: [4, 10] });
  });
  it("gives up when one word is all that differs", () => {
    expect(wordDiff("fooBar", "fooBaz")).toEqual({ a: null, b: null });
  });
  it("gives up when nothing is shared", () => {
    expect(wordDiff("abc def", "xyz uvw")).toEqual({ a: null, b: null });
  });
  it("has no range on the side an insertion leaves untouched", () => {
    expect(wordDiff("foo()", "foo(x)")).toEqual({ a: null, b: [4, 5] });
  });
});

describe("rows", () => {
  it("lists a gap, then its hunk, in git order with emphasis on pairs only", () => {
    const hunks = hunksOf(file());
    const rows = unifiedRows(hunks, gapsOf(hunks, null));
    expect(rows.map((r) => (r.t === "gap" ? r.gap.id : r.cell.line.text))).toEqual([
      "gap:0",
      "c3",
      "old two",
      "new two",
      "extra",
      "c5",
      "gap:1",
      "gone",
      "kept",
      "more",
      "gap:2",
    ]);
    const emph = rows.flatMap((r) => (r.t === "line" && r.cell.emph ? [r.cell.line.text] : []));
    expect(emph).toEqual(["old two", "new two"]);
  });

  it("pairs deletions with additions side by side", () => {
    const hunks = hunksOf(file());
    const rows = splitRows(hunks, []);
    const pairs = rows.flatMap((r) =>
      r.t === "pair" ? [[r.left?.line.text ?? null, r.right?.line.text ?? null]] : [],
    );
    expect(pairs).toEqual([
      ["c3", "c3"],
      ["old two", "new two"],
      [null, "extra"],
      ["c5", "c5"],
      ["gone", "kept"],
      [null, "more"],
    ]);
  });

  it("puts two deletions against one addition", () => {
    const f = parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1,2 +1 @@\n-a\n-b\n+c\n")[0]!;
    const pairs = splitRows(hunksOf(f), []).flatMap((r) =>
      r.t === "pair" ? [[r.left?.line.text ?? null, r.right?.line.text ?? null]] : [],
    );
    expect(pairs).toEqual([
      ["a", "c"],
      ["b", null],
    ]);
  });

  it("only includes the gaps it is given", () => {
    const hunks = hunksOf(file());
    expect(unifiedRows(hunks, []).some((r) => r.t === "gap")).toBe(false);
  });
});

describe("sideTexts", () => {
  it("joins each side and indexes the lines", () => {
    const hunks = hunksOf(file());
    const s = sideTexts(hunks);
    expect(s.oldText.split("\n")).toEqual(["c3", "old two", "c5", "gone"]);
    expect(s.newText.split("\n")).toEqual(["c3", "new two", "extra", "c5", "kept", "more"]);
    const del = hunks[0]!.lines[1]!;
    const add = hunks[0]!.lines[3]!;
    const ctx = hunks[0]!.lines[4]!;
    expect(s.oldIndex.get(del)).toBe(1);
    expect(s.newIndex.get(add)).toBe(2);
    expect(s.oldIndex.get(ctx)).toBe(2);
    expect(s.newIndex.get(ctx)).toBe(3);
    expect(s.newIndex.has(del)).toBe(false);
  });
});

describe("segments", () => {
  it("splits a token at the edges of the emphasis", () => {
    const out = segments(
      "hello world",
      [{ content: "hello world", style: { color: "red" } }],
      [3, 8],
    );
    expect(out.map((s) => [s.text, s.emph, s.style?.color])).toEqual([
      ["hel", false, "red"],
      ["lo wo", true, "red"],
      ["rld", false, "red"],
    ]);
  });
  it("falls back to plain text when the tokens do not match", () => {
    const out = segments("abc", [{ content: "xyz" }], null);
    expect(out).toEqual([{ text: "abc", style: undefined, emph: false }]);
  });
  it("is empty for an empty line", () => {
    expect(segments("", null, null)).toEqual([]);
  });
  it("keeps several tokens apart", () => {
    const out = segments("ab", [{ content: "a" }, { content: "b" }], [0, 2]);
    expect(out.map((s) => [s.text, s.emph])).toEqual([
      ["a", true],
      ["b", true],
    ]);
  });
});

describe("diffstatBlocks", () => {
  const count = (b: string[], k: string) => b.filter((x) => x === k).length;
  it("is empty without changes", () => {
    expect(diffstatBlocks(0, 0)).toEqual(["none", "none", "none", "none", "none"]);
  });
  it("fills with additions only", () => {
    expect(count(diffstatBlocks(10, 0), "add")).toBe(5);
  });
  it("keeps one block for a small share", () => {
    const b = diffstatBlocks(1, 100);
    expect(count(b, "add")).toBe(1);
    expect(count(b, "del")).toBe(4);
  });
  it("pads a small total with empty blocks", () => {
    const b = diffstatBlocks(2, 1);
    expect(count(b, "add")).toBe(2);
    expect(count(b, "del")).toBe(1);
    expect(count(b, "none")).toBe(2);
    expect(b).toHaveLength(5);
  });
});

describe("changeMarks", () => {
  it("marks modified, added and the place of removed lines", () => {
    const marks = changeMarks(file());
    // First hunk: old two -> new two (mod, line 4), extra (add, line 5).
    expect(marks.get(4)).toBe("mod");
    expect(marks.get(5)).toBe("add");
    // Second hunk: gone -> kept (mod, 21), more (add, 22).
    expect(marks.get(21)).toBe("mod");
    expect(marks.get(22)).toBe("add");
  });
  it("marks a deletion above the line that follows it", () => {
    const f = parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1,3 +1,2 @@\n a\n-b\n c\n")[0]!;
    expect([...changeMarks(f)]).toEqual([[1, "del"]]);
  });
  it("marks a deletion at the end of a hunk on its last line", () => {
    const f = parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1,3 +1,2 @@\n a\n b\n-c\n")[0]!;
    expect([...changeMarks(f)]).toEqual([[2, "del"]]);
  });
});

describe("placeReviewComments", () => {
  const line = (
    kind: DiffLine["kind"],
    text: string,
    oldLine: number | null,
    newLine: number | null,
  ): DiffLine => ({ kind, text, oldLine, newLine });
  // Line 5 was removed and line 5 added: the same number on two sides.
  const lines: DiffLine[] = [
    line("context", "keep()", 4, 4),
    line("del", "old()", 5, null),
    line("add", "fresh()", null, 5),
    line("context", "", 6, 6),
    line("context", "", 7, 7),
  ];
  const c = (over: Partial<PlaceableComment> & { id: string }): PlaceableComment => ({
    line: 5,
    excerpt: null,
    ...over,
  });
  const at = (p: ReturnType<typeof placeReviewComments>, l: DiffLine) =>
    (p.placed.get(diffLineKey(l)) ?? []).map((x) => x.id);

  it("keeps old and new sides of one number apart", () => {
    const p = placeReviewComments(
      [
        c({ id: "o", side: "old", excerpt: "old()" }),
        c({ id: "n", side: "new", excerpt: "fresh()" }),
      ],
      lines,
    );
    expect(at(p, lines[1]!)).toEqual(["o"]);
    expect(at(p, lines[2]!)).toEqual(["n"]);
    expect(p.outdated).toEqual([]);
  });

  it("follows a line that moved when its text is unique on that side", () => {
    const p = placeReviewComments(
      [c({ id: "m", side: "new", line: 1, excerpt: "fresh()" })],
      lines,
    );
    expect(at(p, lines[2]!)).toEqual(["m"]);
  });

  it("never shifts onto one of several equal lines, or changed text", () => {
    const p = placeReviewComments(
      [
        c({ id: "blank", side: "new", line: 1, excerpt: "" }),
        c({ id: "gone", side: "new", line: 5, excerpt: "was here()" }),
        c({ id: "hidden", side: "new", line: 40, excerpt: "far away()" }),
      ],
      lines,
    );
    expect(p.outdated.map((x) => x.id)).toEqual(["blank", "gone", "hidden"]);
    expect(p.placed.size).toBe(0);
  });

  it("holds comments written before sides to their exact number and text", () => {
    const p = placeReviewComments(
      [
        c({ id: "legacy", line: 4, excerpt: "keep()" }),
        c({ id: "legacy-moved", line: 9, excerpt: "fresh()" }),
      ],
      lines,
    );
    expect(at(p, lines[0]!)).toEqual(["legacy"]);
    expect(p.outdated.map((x) => x.id)).toEqual(["legacy-moved"]);
  });

  it("leaves file-level comments to the file", () => {
    const p = placeReviewComments([c({ id: "file", line: null })], lines);
    expect(p.placed.size).toBe(0);
    expect(p.outdated).toEqual([]);
  });

  it("sides follow the line kind", () => {
    expect(sideOf(lines[1]!)).toBe("old");
    expect(sideOf(lines[2]!)).toBe("new");
    expect(sideOf(lines[0]!)).toBe("new");
  });

  it("the follow-up names a removed line's side", () => {
    const text = formatReviewFollowUp([
      {
        id: "x",
        file: "a.ts",
        line: 5,
        side: "old",
        excerpt: "old()",
        text: "why?",
        createdAt: "",
      },
    ]);
    expect(text).toContain("a.ts:5 (removed line): why?");
    expect(text).toContain("  > old()");
  });
});
