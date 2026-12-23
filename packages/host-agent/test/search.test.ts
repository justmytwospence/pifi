// @module-tag slow
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WorkspaceSearchResult } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchWorkspace } from "../src/search.js";

let dir: string;
/** The searched worktree; `dir` also holds what must not be found. */
let root: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pifi-search-")));
  root = join(dir, "repo");
  mkdirSync(root);
  execFileSync("git", ["init", "-q", root]);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function put(file: string, text: string | Buffer): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

async function search(query: string, caseSensitive = false) {
  return WorkspaceSearchResult.parse(await searchWorkspace(root, { query, caseSensitive }));
}

/** An `rg` that is this shell script. */
function fakeRg(script: string): string {
  const path = join(dir, "rg");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** An `rg` that prints these messages, then does `then`. */
function printingRg(messages: object[], then = "exit 0"): string {
  const out = join(dir, "out.jsonl");
  writeFileSync(out, messages.map((m) => `${JSON.stringify(m)}\n`).join(""));
  return fakeRg(`cat '${out}'\n${then}`);
}

function match(path: object, lines: object, start = 0, end = 6) {
  return { type: "match", data: { path, lines, line_number: 1, submatches: [{ start, end }] } };
}

const ask = { query: "needle", caseSensitive: false };

describe("searchWorkspace", () => {
  it("finds lines with their paths, numbers and ranges", async () => {
    put("src/a.ts", "one\r\nthe Needle and the needle\r\n");
    expect(await search("needle")).toEqual({
      lines: [
        {
          path: "src/a.ts",
          line: 2,
          text: "the Needle and the needle",
          ranges: [
            [4, 10],
            [19, 25],
          ],
        },
      ],
      truncated: false,
    });
    expect((await search("Needle", true)).lines[0]?.ranges).toEqual([[4, 10]]);
  });

  it("skips ignored, hidden, linked, worktree and binary files", async () => {
    put("kept.txt", "needle");
    put(".gitignore", "ignored.txt\n");
    put("ignored.txt", "needle");
    put(".hidden", "needle");
    put(".git/needle.txt", "needle");
    put(".worktrees/other/a.txt", "needle");
    put("binary.bin", "needle\n\0\n");
    put("late-binary.bin", `needle\n${"a".repeat(200_000)}\n\0\n`);
    put("large.txt", `needle\n${"a".repeat(1024 * 1024)}`);
    writeFileSync(join(dir, "outside.txt"), "needle");
    mkdirSync(join(dir, "outside"));
    writeFileSync(join(dir, "outside", "b.txt"), "needle");
    symlinkSync(join(dir, "outside.txt"), join(root, "link.txt"));
    symlinkSync(join(dir, "outside"), join(root, "linkdir"));
    expect((await search("needle")).lines.map((l) => l.path)).toEqual(["kept.txt"]);
  });

  it("searches a worktree inside an ignored .worktrees folder", async () => {
    put(".gitignore", ".worktrees/\n");
    put(".worktrees/branch/.git", "gitdir: ../../.git\n");
    put(".worktrees/branch/a.txt", "needle");
    const found = await searchWorkspace(join(root, ".worktrees/branch"), ask);
    expect(found.lines.map((l) => l.path)).toEqual(["a.txt"]);
  });

  it("takes a query that looks like a flag or a pattern literally", async () => {
    put("a.txt", "run --files now\nfoo.*bar\nfooXbar\n");
    expect((await search("--files")).lines.map((l) => l.line)).toEqual([1]);
    expect((await search("foo.*")).lines.map((l) => l.line)).toEqual([2]);
    expect(await search("absent")).toEqual({ lines: [], truncated: false });
  });

  it("refuses a query that is not one line of text", async () => {
    for (const query of ["", "  ", "a\nb", "a\0b", "a".repeat(257)]) {
      await expect(searchWorkspace(root, { query, caseSensitive: false })).rejects.toMatchObject({
        code: "invalid_request",
      });
    }
  });

  it("converts byte offsets to UTF-16", async () => {
    put("a.txt", "é 😀 café needle 😀 needle\n");
    put("latin1.txt", Buffer.from("caf\xe9 needle\n", "latin1"));
    const found = await search("needle");
    expect(found.lines).toHaveLength(2);
    for (const line of found.lines) {
      expect(line.ranges.map(([from, to]) => line.text.slice(from, to))).toEqual(
        line.ranges.map(() => "needle"),
      );
    }
    const accented = await search("CAFÉ");
    expect(accented.lines.map((l) => l.ranges.map(([a, b]) => l.text.slice(a, b)))).toEqual([
      ["café"],
    ]);
  });

  it("cuts a long line around its first match without splitting a character", async () => {
    for (const [name, lead] of [
      ["even.txt", ""],
      ["odd.txt", "x"],
    ] as const) {
      put(name, `${lead}${"😀".repeat(200)}needle${"😀".repeat(200)}needle\n`);
    }
    put("end.txt", `${"a".repeat(500)}needle\n`);
    const found = await search("needle");
    expect(found.lines).toHaveLength(3);
    for (const line of found.lines) {
      expect(line.text.length).toBeLessThanOrEqual(300);
      expect(line.text.length).toBeGreaterThanOrEqual(298);
      expect(line.text.isWellFormed()).toBe(true);
      expect(line.ranges).toHaveLength(1);
      const [from, to] = line.ranges[0]!;
      expect(line.text.slice(from, to)).toBe("needle");
    }
  });

  it("clips a range that the excerpt cuts", async () => {
    put("a.txt", `needle${"a".repeat(291)}needle${"a".repeat(100)}\n`);
    expect((await search("needle")).lines[0]?.ranges).toEqual([
      [0, 6],
      [297, 300],
    ]);
  });

  it("stops at 200 lines", async () => {
    put("a.txt", "needle\n".repeat(200));
    const all = await search("needle");
    expect([all.lines.length, all.truncated]).toEqual([200, false]);
    put("b.txt", "needle\n");
    const cut = await search("needle");
    expect([cut.lines.length, cut.truncated]).toEqual([200, true]);
  });

  it("stops at 256 KiB of result", async () => {
    put("a.txt", `needle${"\u0001".repeat(300)}\n`.repeat(200));
    const found = await search("needle");
    expect(found.truncated).toBe(true);
    expect(found.lines.length).toBeGreaterThan(0);
    expect(found.lines.length).toBeLessThan(200);
    expect(Buffer.byteLength(JSON.stringify(found))).toBeLessThanOrEqual(256 * 1024);
  });

  it("stops reading at 4 MiB of output", async () => {
    const rg = printingRg(
      [match({ text: "./a" }, { text: "needle\n" })],
      'while :; do echo \'{"type":"context","data":{}}\'; done',
    );
    const found = await searchWorkspace(root, ask, { rg, timeoutMs: 30_000 });
    expect([found.lines.length, found.truncated]).toEqual([1, true]);
  });

  it("skips a path that is not UTF-8, decodes such a line, and drops a binary file", async () => {
    const lines = Buffer.from("\xff needle\n", "latin1").toString("base64");
    const rg = printingRg([
      match({ bytes: "/w==" }, { text: "needle\n" }),
      match({ text: "./kept" }, { bytes: lines }, 2, 8),
      { type: "begin", data: { path: { text: "./bin" } } },
      match({ text: "./bin" }, { text: "needle\n" }),
      { type: "end", data: { path: { text: "./bin" }, binary_offset: 9 } },
    ]);
    expect(await searchWorkspace(root, ask, { rg })).toEqual({
      lines: [{ path: "kept", line: 1, text: "\ufffd needle", ranges: [[2, 8]] }],
      truncated: false,
    });
  });

  it("kills a stalled rg and returns what it had", async () => {
    const pidFile = join(dir, "pid");
    const rg = printingRg(
      [match({ text: "./a" }, { text: "needle\n" })],
      `echo $$ > '${pidFile}'\nexec sleep 30`,
    );
    const found = await searchWorkspace(root, ask, { rg, timeoutMs: 2000 });
    expect([found.lines.length, found.truncated]).toEqual([1, true]);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });

  it("refuses a third search and frees the slots afterwards", async () => {
    const rg = fakeRg("exec sleep 30");
    const running = [1, 2].map(() => searchWorkspace(root, ask, { rg, timeoutMs: 500 }));
    await expect(searchWorkspace(root, ask)).rejects.toMatchObject({
      code: "rate_limited",
      message: "Too many searches on this host; try again",
    });
    expect((await Promise.all(running)).map((r) => r.truncated)).toEqual([true, true]);
    expect((await search("needle")).lines).toEqual([]);
  });

  it("says to install ripgrep, and keeps no slot after a failure", async () => {
    for (const opts of [{ rg: join(dir, "nothing") }, { env: { PATH: dir } }, { rg: "nothing" }]) {
      await expect(searchWorkspace(root, ask, opts)).rejects.toMatchObject({
        code: "unsupported_capability",
        message: "Install ripgrep on this host",
      });
    }
    for (let i = 0; i < 3; i++) {
      await expect(searchWorkspace(join(dir, "gone"), ask)).rejects.toMatchObject({
        code: "not_found",
      });
    }
    expect((await search("needle")).lines).toEqual([]);
  });

  it("does not run an rg found through a relative PATH entry", async () => {
    put("rg", "#!/bin/sh\nexit 2\n");
    chmodSync(join(root, "rg"), 0o755);
    put("a.txt", "needle");
    const env = { PATH: `.:${process.env.PATH}` };
    expect((await searchWorkspace(root, ask, { env })).lines).toHaveLength(1);
  });

  it("does not repeat rg's error output", async () => {
    const rg = fakeRg("echo '/secret/path: boom' >&2\nexit 2");
    await expect(searchWorkspace(root, ask, { rg })).rejects.toMatchObject({
      code: "internal",
      message: "Search failed on this host",
    });
  });
});
