import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mainCheckoutOf,
  type ProjectSettingsPaths,
  ProjectSettingsWatcher,
  projectSettingsDir,
  readManifest,
  readProjectSetting,
  writeProjectSetting,
} from "../src/projectSettings.js";

let root: string;
let paths: ProjectSettingsPaths;
let repo: string;
let target: { commonDir: string; root: string };
let dir: string;
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const b64 = (s: string) => Buffer.from(s).toString("base64");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pifi-project-settings-")));
  paths = { agentDir: join(root, "home", ".pi", "agent"), home: join(root, "home") };
  repo = join(root, "home", "Projects", "app");
  mkdirSync(join(repo, ".git"), { recursive: true });
  target = { commonDir: join(repo, ".git"), root: repo };
  dir = join(paths.agentDir, "projects", "home", "Projects", "app");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("project settings directory", () => {
  it("keys by the main checkout under home, or by absolute path outside it", () => {
    expect(projectSettingsDir(mainCheckoutOf(target), paths)).toBe(dir);
    // A linked worktree's common dir still names the main checkout.
    expect(
      mainCheckoutOf({ commonDir: join(repo, ".git"), root: join(repo, ".worktrees/x") }),
    ).toBe(repo);
    // A common dir not named .git (separate git dir): the checkout's own top level.
    expect(mainCheckoutOf({ commonDir: join(root, "git", "app.git"), root: repo })).toBe(repo);
    const outside = join(root, "srv", "app");
    expect(projectSettingsDir(outside, paths)).toBe(
      join(paths.agentDir, "projects", "root", outside.slice(1)),
    );
  });
});

describe("readManifest", () => {
  it("lists regular files with sizes and hashes, never contents", () => {
    expect(readManifest(dir, paths)).toEqual({
      dir: "~/.pi/agent/projects/home/Projects/app",
      files: [],
    });
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "tool-gate.json"), '{"allow":[]}');
    writeFileSync(join(dir, ".hidden"), "x");
    writeFileSync(join(root, "elsewhere.json"), "{}");
    symlinkSync(join(root, "elsewhere.json"), join(dir, "issues.json"));
    const m = readManifest(dir, paths);
    expect(m.files).toEqual([
      { name: "issues.json", size: 2, sha256: sha("{}") },
      { name: "tool-gate.json", size: 12, sha256: sha('{"allow":[]}') },
    ]);
    expect(JSON.stringify(m)).not.toContain("allow");
  });
});

describe("writeProjectSetting", () => {
  const input = (content: string, expectedSha256: string | null) => ({
    file: "tool-gate.json",
    contentBase64: b64(content),
    sha256: sha(content),
    expectedSha256,
  });
  const backups = () => join(root, "backup");

  it("creates a missing file when the target expected none", () => {
    const r = writeProjectSetting(target, input("{}", null), paths, backups());
    expect(readFileSync(join(dir, "tool-gate.json"), "utf8")).toBe("{}");
    expect(statSync(join(dir, "tool-gate.json")).mode & 0o777).toBe(0o600);
    expect(r.settings.files).toEqual([{ name: "tool-gate.json", size: 2, sha256: sha("{}") }]);
  });

  it("replaces only the confirmed version, keeps a backup and the mode", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tool-gate.json"), "old");
    chmodSync(join(dir, "tool-gate.json"), 0o644);
    expect(() => writeProjectSetting(target, input("new", sha("other")), paths, backups())).toThrow(
      /changed on this host/,
    );
    expect(() => writeProjectSetting(target, input("new", null), paths, backups())).toThrow(
      /changed on this host/,
    );
    writeProjectSetting(target, input("new", sha("old")), paths, backups());
    expect(readFileSync(join(dir, "tool-gate.json"), "utf8")).toBe("new");
    expect(statSync(join(dir, "tool-gate.json")).mode & 0o777).toBe(0o644);
    const saved = readdirSync(backups());
    expect(saved).toHaveLength(1);
    expect(readFileSync(join(backups(), saved[0]!), "utf8")).toBe("old");
    // Writing what is already there succeeds (a re-sent command), whatever it expected.
    writeProjectSetting(target, input("new", sha("old")), paths, backups());
    expect(readdirSync(backups())).toHaveLength(1);
    expect(readdirSync(dir)).toEqual(["tool-gate.json"]);
  });

  it("refuses bad names, mismatched content and symlinks", () => {
    expect(() =>
      writeProjectSetting(target, { ...input("{}", null), file: "../x.json" }, paths, null),
    ).toThrow();
    expect(() =>
      writeProjectSetting(target, { ...input("{}", null), sha256: sha("x") }, paths, null),
    ).toThrow(/does not match/);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, "real.json"), "old");
    symlinkSync(join(root, "real.json"), join(dir, "tool-gate.json"));
    expect(() => writeProjectSetting(target, input("new", sha("old")), paths, null)).toThrow(
      /symbolic link/,
    );
    expect(readFileSync(join(root, "real.json"), "utf8")).toBe("old");
  });
});

describe("readProjectSetting", () => {
  it("reads a file whole, and refuses missing or large ones", () => {
    expect(() => readProjectSetting(target, "tool-gate.json", paths)).toThrow(/does not exist/);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tool-gate.json"), "{}");
    expect(readProjectSetting(target, "tool-gate.json", paths)).toEqual({
      size: 2,
      sha256: sha("{}"),
      contentBase64: b64("{}"),
    });
    writeFileSync(join(dir, "big.json"), Buffer.alloc(300 * 1024));
    expect(() => readProjectSetting(target, "big.json", paths)).toThrow(/256 KiB/);
  });
});

describe("ProjectSettingsWatcher", () => {
  it("reports watched checkouts, then each change, until the next welcome", () => {
    vi.useFakeTimers();
    const events = new EventEmitter();
    const sendProjectSettings = vi.fn(() => true);
    const w = new ProjectSettingsWatcher({
      link: { sendProjectSettings, events } as never,
      paths,
      backupDir: null,
      everyMs: 1000,
    });
    const r = w.watch([target]);
    expect(r.reports).toEqual([
      { commonDir: target.commonDir, settings: readManifest(dir, paths) },
    ]);
    vi.advanceTimersByTime(3000);
    expect(sendProjectSettings).not.toHaveBeenCalled();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "pi-ship.json"), "{}");
    vi.advanceTimersByTime(1000);
    expect(sendProjectSettings).toHaveBeenCalledTimes(1);
    expect(sendProjectSettings).toHaveBeenLastCalledWith(target.commonDir, {
      dir: "~/.pi/agent/projects/home/Projects/app",
      files: [{ name: "pi-ship.json", size: 2, sha256: sha("{}") }],
    });
    events.emit("welcome");
    writeFileSync(join(dir, "issues.json"), "{}");
    vi.advanceTimersByTime(2000);
    expect(sendProjectSettings).toHaveBeenCalledTimes(1);
    w.stop();
  });
});
