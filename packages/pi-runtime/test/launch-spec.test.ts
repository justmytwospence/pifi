import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSpec, specPath, wakeArgs, writeSpec } from "../src/launch-spec.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("wakeArgs", () => {
  it("keeps configuration flags with their values", () => {
    expect(
      wakeArgs([
        "--provider",
        "anthropic",
        "--model=claude-x",
        "--models",
        "a,b",
        "--thinking",
        "high",
        "--system-prompt",
        "Be brief",
        "--append-system-prompt=More",
        "--tools",
        "read,bash",
        "-t",
        "edit",
        "--exclude-tools",
        "mcp__*",
        "-xt",
        "write",
        "--extension",
        "./ext.ts",
        "-e",
        "other.ts",
        "--skill",
        "s",
        "--prompt-template",
        "p",
        "--theme",
        "dark",
        "--agent-dir",
        "/a",
        "--session-dir=/s",
        "--tui-mode",
        "compact",
        "--no-tools",
        "-nt",
        "--no-builtin-tools",
        "-nbt",
        "--no-extensions",
        "-ne",
        "--no-mcp",
        "--no-skills",
        "-ns",
        "--no-prompt-templates",
        "-np",
        "--no-themes",
        "--no-context-files",
        "-nc",
        "--approve",
        "-a",
        "--no-approve",
        "-na",
        "--offline",
        "--verbose",
      ]),
    ).toEqual([
      "--provider",
      "anthropic",
      "--model=claude-x",
      "--models",
      "a,b",
      "--thinking",
      "high",
      "--system-prompt",
      "Be brief",
      "--append-system-prompt=More",
      "--tools",
      "read,bash",
      "-t",
      "edit",
      "--exclude-tools",
      "mcp__*",
      "-xt",
      "write",
      "--extension",
      "./ext.ts",
      "-e",
      "other.ts",
      "--skill",
      "s",
      "--prompt-template",
      "p",
      "--theme",
      "dark",
      "--agent-dir",
      "/a",
      "--session-dir=/s",
      "--tui-mode",
      "compact",
      "--no-tools",
      "-nt",
      "--no-builtin-tools",
      "-nbt",
      "--no-extensions",
      "-ne",
      "--no-mcp",
      "--no-skills",
      "-ns",
      "--no-prompt-templates",
      "-np",
      "--no-themes",
      "--no-context-files",
      "-nc",
      "--approve",
      "-a",
      "--no-approve",
      "-na",
      "--offline",
      "--verbose",
    ]);
  });

  it("drops prompts, files, session selectors and unknown flags", () => {
    expect(
      wakeArgs([
        "-c",
        "--model",
        "m",
        "-r",
        "--session",
        "/tmp/s.jsonl",
        "--session-id",
        "abc",
        "--name",
        "My session",
        "--fork",
        "--frobnicate",
        "@notes.md",
        "fix the bug",
        "--name=Other",
        "--thinking",
        "low",
      ]),
    ).toEqual(["--model", "m", "--thinking", "low"]);
  });

  it("nothing after -- survives", () => {
    expect(wakeArgs(["--model", "m", "--", "--thinking", "high", "-e", "x"])).toEqual([
      "--model",
      "m",
    ]);
    // A value flag with no value, or with `--` as its value, ends the list.
    expect(wakeArgs(["--offline", "--model"])).toEqual(["--offline"]);
    expect(wakeArgs(["--offline", "--model", "--", "x"])).toEqual(["--offline"]);
  });
});

describe("launch spec files", () => {
  it("are written for this user only and read back", () => {
    const dir = mkdtempSync(join(tmpdir(), "pifi-spec-"));
    dirs.push(dir);
    const path = specPath(join(dir, "term-01234567.sock"));
    expect(path).toBe(join(dir, "term-01234567.sock.spec.json"));
    const spec = { argv: ["--model", "m"], cwd: dir, env: { A: "1" }, piBin: "/bin/pi" };
    writeSpec(path, spec);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readSpec(path)).toEqual(spec);
    writeFileSync(path, JSON.stringify({ argv: [1], cwd: dir, env: {}, piBin: "pi" }));
    expect(readSpec(path)).toBeNull();
    expect(readSpec(join(dir, "missing"))).toBeNull();
  });
});
