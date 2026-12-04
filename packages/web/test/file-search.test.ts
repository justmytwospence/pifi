import { describe, expect, it } from "vitest";
import { matchFile, searchFiles } from "../src/features/code/fileSearch";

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
});
