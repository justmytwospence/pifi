import { describe, expect, it } from "vitest";
import { matchFile, parseFileQuery, searchFiles } from "../src/features/code/fileSearch";

const PATHS = [
  "packages/web/src/features/code/History.tsx",
  "packages/web/src/features/code/history-old.ts",
  "packages/host-agent/src/git.ts",
  "docs/development.md",
  "README.md",
];

describe("matchFile", () => {
  it("matches a subsequence case-insensitively and reports the hits", () => {
    const m = matchFile("src/HistoryTab.tsx", "htab");
    expect(m).not.toBeNull();
    expect(m!.hits.map((i) => "src/HistoryTab.tsx"[i]!.toLowerCase()).join("")).toBe("htab");
  });
  it("returns null when the query is not a subsequence or empty", () => {
    expect(matchFile("a/b.ts", "zz")).toBeNull();
    expect(matchFile("a/b.ts", "  ")).toBeNull();
  });
});

describe("searchFiles", () => {
  it("prefers file-name matches over directory matches", () => {
    expect(searchFiles(PATHS, "git")[0]!.path).toBe("packages/host-agent/src/git.ts");
  });
  it("ranks an exact file name first", () => {
    expect(searchFiles(PATHS, "readme.md")[0]!.path).toBe("README.md");
  });
  it("ignores spaces and limits the results", () => {
    expect(searchFiles(PATHS, "hist tsx")[0]!.path).toBe(
      "packages/web/src/features/code/History.tsx",
    );
    expect(searchFiles(PATHS, "s", 2)).toHaveLength(2);
  });
  it("matches every term in any order", () => {
    const forward = searchFiles(PATHS, "host git");
    expect(forward.map((m) => m.path)).toEqual(["packages/host-agent/src/git.ts"]);
    expect(searchFiles(PATHS, "git  host")).toEqual(forward);
    expect(searchFiles(PATHS, "git zz")).toEqual([]);
    expect(searchFiles(PATHS, "  ")).toEqual([]);
  });
  it("merges the hits of all terms, sorted and without repeats", () => {
    const [m] = searchFiles(["src/git.ts"], "ts git t");
    expect(m!.hits).toEqual([...new Set(m!.hits)].sort((a, b) => a - b));
    expect(m!.hits.map((i) => "src/git.ts"[i]).join("")).toBe("gits");
  });
  it("orders equal matches by path", () => {
    expect(searchFiles(["b/x", "a/x"], "x").map((m) => m.path)).toEqual(["a/x", "b/x"]);
  });
  it("ignores a line number when matching", () => {
    expect(searchFiles(PATHS, "git.ts:12")).toEqual(searchFiles(PATHS, "git.ts"));
    expect(searchFiles(PATHS, "git.ts:0")).toEqual([]);
  });
});

describe("parseFileQuery", () => {
  it("splits terms and takes a trailing line number", () => {
    expect(parseFileQuery(" host  git.ts:40 ")).toEqual({ terms: ["host", "git.ts"], line: 40 });
    expect(parseFileQuery("git.ts")).toEqual({ terms: ["git.ts"], line: null });
    expect(parseFileQuery("")).toEqual({ terms: [], line: null });
  });
  it("keeps an invalid suffix as text", () => {
    for (const query of [":12", "a.ts:0", "a.ts:-1", "a.ts:", "a.ts:x", "a.ts:9007199254740993"]) {
      expect(parseFileQuery(query)).toEqual({ terms: [query], line: null });
    }
    expect(parseFileQuery("a.ts :12")).toEqual({ terms: ["a.ts", ":12"], line: null });
  });
});
