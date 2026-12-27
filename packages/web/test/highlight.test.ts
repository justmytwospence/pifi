import { describe, expect, it } from "vitest";
import {
  commandSegments,
  highlight,
  langFor,
  outputSegments,
  shouldHighlight,
} from "../src/lib/highlight";

const textOf = (lines: { content: string }[][] | null) =>
  lines?.map((l) => l.map((t) => t.content).join("")).join("\n");
const colors = (line: { style?: Record<string, string> }[] | undefined) =>
  new Set(line?.map((t) => t.style?.["--shiki-light"]).filter(Boolean));

describe("highlight", () => {
  it("maps names and aliases to languages", () => {
    expect(langFor("src/a.ts")).toBe("typescript");
    expect(langFor("Dockerfile")).toBe("dockerfile");
    expect(langFor("x.unknown")).toBeNull();
    expect(langFor("sh")).toBe("shellscript");
    expect(langFor("yml")).toBe("yaml");
    expect(langFor("c++")).toBe("cpp");
    expect(langFor("py")).toBe("python");
    expect(langFor(undefined)).toBeNull();
  });
  it("skips unsupported and oversized text", () => {
    expect(shouldHighlight("a", null)).toBe(false);
    expect(shouldHighlight("a\n".repeat(5000), "typescript")).toBe(false);
    expect(shouldHighlight("a\n".repeat(100), "typescript")).toBe(true);
  });

  const heredoc = [
    "set -e; python3 - <<'PY'",
    "import json",
    "",
    'print(f"cat <<EOF {1}")',
    "PY",
    "node <<-JS && echo done",
    "\tconst a = 1;",
    "\tJS",
    "cat > notes.md <<EOF",
    "import nothing",
    "EOF",
  ].join("\n");

  it("reads a script a command feeds to an interpreter in the script's language", () => {
    const segments = commandSegments(heredoc);
    expect(segments.map((s) => [s.lang, s.lines.length])).toEqual([
      ["shellscript", 1],
      ["python", 3],
      ["shellscript", 2],
      ["javascript", 1],
      ["shellscript", 4],
    ]);
    expect(segments.flatMap((s) => s.lines).join("\n")).toBe(heredoc);
    // Still arriving, or no heredoc at all: shell.
    for (const text of ["python3 - <<'PY'\nimport json", 'python3 <<< "print(1)"', "echo hi"])
      expect(commandSegments(text).map((s) => s.lang)).toEqual(["shellscript"]);
  });

  it("colors a command and changes none of its text", async () => {
    const lines = await highlight(heredoc, null, "command");
    expect(textOf(lines)).toBe(heredoc);
    expect(colors(lines![1]).size).toBeGreaterThan(1);
    expect(colors(lines![0]).size).toBeGreaterThan(1);
  });

  it("recognizes JSON and search results in output, and leaves logs alone", async () => {
    const found = "src/a.ts:3:export const a = 1;\nsrc/a.ts:4:/* open\nlib/b.py:9:4:def b():\n";
    expect(outputSegments(found)?.map((s) => [s.lang, s.prefix])).toEqual([
      ["typescript", ["src/a.ts:3:", "src/a.ts:4:"]],
      ["python", ["lib/b.py:9:4:"]],
      [null, undefined],
    ]);
    expect(textOf(await highlight(found, null, "output"))).toBe(found);
    expect(outputSegments('{\n  "a": [1]\n}')?.[0]?.lang).toBe("json");
    for (const log of [
      "Compiling\nsrc/a.ts:3:5: error: no such name\nDone",
      "12:30:01 started\nlistening on http://localhost:3000",
      "{ not json",
      "one\ntwo\nthree\nsrc/a.ts:1:x\nfour",
    ])
      expect(outputSegments(log)).toBeNull();
  });

  it("does not look at a block past the size limit", async () => {
    expect(await highlight("a.ts:1:x\n".repeat(5001), null, "output")).toBeNull();
    expect(await highlight("echo hi\n".repeat(5001), null, "command")).toBeNull();
  });
});
