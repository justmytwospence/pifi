import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  PiFiError,
  PROJECT_SETTINGS_COPY_MAX_BYTES,
  PROJECT_SETTINGS_HASH_MAX_BYTES,
  PROJECT_SETTINGS_MAX_FILES,
  type ProjectSettingsFile,
  ProjectSettingsFileName,
  type ProjectSettingsManifest,
  type ProjectSettingsReadResult,
  type ProjectSettingsReport,
  type ProjectSettingsTarget,
  type ProjectSettingsWriteResult,
} from "@pifi/protocol";
import type { CoordinatorLink } from "./link.js";
import type { Logger } from "./logger.js";
import { piAgentDir } from "./piKeymap.js";

/**
 * Per-project Pi settings directories (pi-plugins' "Project settings" guide). The key rule mirrors
 * pi-plugins' `packages/pi-tool-gate/src/project-config.ts` (`mainCheckout`, `projectConfigDir`):
 * the main checkout is the parent of the Git common dir when that is named `.git`, else the
 * checkout's own top level; its directory is `<agent dir>/projects/home/<path under $HOME>` or
 * `<agent dir>/projects/root/<absolute path>`. The files are opaque here: listed and hashed,
 * copied whole on a confirmed request, never parsed.
 */

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export interface ProjectSettingsPaths {
  /** Pi's agent directory (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). */
  agentDir: string;
  /** The home directory the plugins key paths under. */
  home: string;
}

export function defaultProjectSettingsPaths(
  env: NodeJS.ProcessEnv = process.env,
): ProjectSettingsPaths {
  return { agentDir: piAgentDir(env), home: env.HOME || homedir() };
}

/** The main checkout a checkout's settings are keyed by. */
export function mainCheckoutOf(t: ProjectSettingsTarget): string {
  return path.basename(t.commonDir) === ".git" ? real(path.dirname(t.commonDir)) : real(t.root);
}

/** `projectConfigDir` from pi-plugins: this main checkout's settings directory. */
export function projectSettingsDir(main: string, p: ProjectSettingsPaths): string {
  const abs = real(path.resolve(main));
  const rel = path.relative(real(p.home), abs);
  const inside =
    rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  return inside
    ? path.join(p.agentDir, "projects", "home", rel)
    : path.join(p.agentDir, "projects", "root", abs.slice(path.parse(abs).root.length));
}

function targetDir(t: ProjectSettingsTarget, p: ProjectSettingsPaths): string {
  if (!path.isAbsolute(t.commonDir) || !path.isAbsolute(t.root)) {
    throw new PiFiError("invalid_request", "Checkout paths must be absolute");
  }
  const dir = projectSettingsDir(mainCheckoutOf(t), p);
  const base = path.join(p.agentDir, "projects");
  const rel = path.relative(base, dir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new PiFiError("invalid_request", "Settings directory is outside the projects folder");
  }
  return dir;
}

/** The directory as shown to people: the host user's home as `~`. */
function displayDir(dir: string, p: ProjectSettingsPaths): string {
  const rel = path.relative(p.home, dir);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? `~/${rel}` : dir;
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function validName(name: string): boolean {
  return ProjectSettingsFileName.safeParse(name).success;
}

function statOrNull(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

/** List one settings directory: regular files (symlinks followed, as the plugins read them). */
export function readManifest(dir: string, p: ProjectSettingsPaths): ProjectSettingsManifest {
  let names: string[];
  try {
    names = readdirSync(dir).filter(validName).sort();
  } catch {
    names = [];
  }
  const files: ProjectSettingsFile[] = [];
  let truncated = false;
  for (const name of names) {
    const st = statOrNull(path.join(dir, name));
    if (!st?.isFile()) continue;
    if (files.length >= PROJECT_SETTINGS_MAX_FILES) {
      truncated = true;
      break;
    }
    let hash: string | null = null;
    if (st.size <= PROJECT_SETTINGS_HASH_MAX_BYTES) {
      try {
        hash = sha256(readFileSync(path.join(dir, name)));
      } catch {
        hash = null;
      }
    }
    files.push({ name, size: st.size, sha256: hash });
  }
  return { dir: displayDir(dir, p), files, ...(truncated ? { truncated } : {}) };
}

/** A cheap change signature: names, sizes and mtimes. */
function signature(dir: string): string {
  try {
    return readdirSync(dir)
      .filter(validName)
      .sort()
      .map((name) => {
        const st = statOrNull(path.join(dir, name));
        return st ? `${name}:${st.size}:${st.mtimeMs}:${st.ino}` : `${name}:-`;
      })
      .join("\n");
  } catch {
    return "missing";
  }
}

/** Read one file for a copy. */
export function readProjectSetting(
  t: ProjectSettingsTarget,
  file: string,
  p: ProjectSettingsPaths,
): ProjectSettingsReadResult {
  const full = path.join(targetDir(t, p), ProjectSettingsFileName.parse(file));
  const st = statOrNull(full);
  if (!st?.isFile()) throw new PiFiError("not_found", `${file} does not exist on this host`);
  if (st.size > PROJECT_SETTINGS_COPY_MAX_BYTES) {
    throw new PiFiError("too_large", `${file} is larger than 256 KiB`);
  }
  const buf = readFileSync(full);
  if (buf.length > PROJECT_SETTINGS_COPY_MAX_BYTES) {
    throw new PiFiError("too_large", `${file} is larger than 256 KiB`);
  }
  return { size: buf.length, sha256: sha256(buf), contentBase64: buf.toString("base64") };
}

export interface WriteProjectSettingInput {
  file: string;
  contentBase64: string;
  sha256: string;
  expectedSha256: string | null;
}

/**
 * Replace one file when its current hash is still `expectedSha256` (null: absent). Writing what
 * is already there succeeds without a change, so a re-sent command is harmless. The previous
 * copy is kept in `backupDir`. Symlinked files are refused: their target is the host's choice.
 */
export function writeProjectSetting(
  t: ProjectSettingsTarget,
  input: WriteProjectSettingInput,
  p: ProjectSettingsPaths,
  backupDir: string | null,
): ProjectSettingsWriteResult {
  const dir = targetDir(t, p);
  const name = ProjectSettingsFileName.parse(input.file);
  const content = Buffer.from(input.contentBase64, "base64");
  if (content.length > PROJECT_SETTINGS_COPY_MAX_BYTES) {
    throw new PiFiError("too_large", `${name} is larger than 256 KiB`);
  }
  if (sha256(content) !== input.sha256) {
    throw new PiFiError("invalid_request", "Content does not match its hash");
  }
  const full = path.join(dir, name);
  let current: { sha: string; mode: number } | null = null;
  let link: Stats | null = null;
  try {
    link = lstatSync(full);
  } catch {
    link = null;
  }
  if (link) {
    if (link.isSymbolicLink()) {
      throw new PiFiError(
        "conflict",
        `${name} is a symbolic link on this host; change the file it points to there`,
      );
    }
    if (!link.isFile()) throw new PiFiError("conflict", `${name} is not a regular file`);
    current = { sha: sha256(readFileSync(full)), mode: link.mode & 0o777 };
  }
  if (current?.sha === input.sha256) return { settings: readManifest(dir, p) };
  if ((current?.sha ?? null) !== input.expectedSha256) {
    throw new PiFiError("conflict", `${name} changed on this host since you compared it`, {
      currentSha256: current?.sha ?? null,
    });
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (current && backupDir) {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    copyFileSync(full, path.join(backupDir, `${stamp}-${current.sha.slice(0, 12)}-${name}`));
  }
  const tmp = path.join(dir, `.${name}.pifi-${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, content, { mode: current?.mode ?? 0o600, flag: "wx" });
    renameSync(tmp, full);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return { settings: readManifest(dir, p) };
}

interface Watched {
  target: ProjectSettingsTarget;
  dir: string;
  seen: string;
}

/**
 * Report the project settings of the checkouts the coordinator names (`projectSettings.watch`),
 * then send a `projectSettings` frame whenever one changes. The list is dropped on each welcome:
 * the coordinator names its checkouts again after every connection, and an older coordinator
 * never does, so it never receives frames it does not know.
 */
export class ProjectSettingsWatcher {
  private watched = new Map<string, Watched>();
  private readonly timer: NodeJS.Timeout;
  private readonly onWelcome = () => this.watched.clear();

  constructor(
    private readonly opts: {
      link: Pick<CoordinatorLink, "sendProjectSettings" | "events">;
      paths: ProjectSettingsPaths;
      backupDir: string | null;
      log?: Logger;
      everyMs?: number;
    },
  ) {
    this.timer = setInterval(() => this.tick(), opts.everyMs ?? 10_000);
    this.timer.unref?.();
    opts.link.events.on("welcome", this.onWelcome);
  }

  watch(targets: ProjectSettingsTarget[]): { reports: ProjectSettingsReport[] } {
    const next = new Map<string, Watched>();
    const reports: ProjectSettingsReport[] = [];
    for (const target of targets) {
      let dir: string;
      try {
        dir = targetDir(target, this.opts.paths);
      } catch {
        continue;
      }
      const seen = signature(dir);
      next.set(target.commonDir, { target, dir, seen });
      reports.push({ commonDir: target.commonDir, settings: readManifest(dir, this.opts.paths) });
    }
    this.watched = next;
    return { reports };
  }

  read(t: ProjectSettingsTarget, file: string): ProjectSettingsReadResult {
    return readProjectSetting(t, file, this.opts.paths);
  }

  write(t: ProjectSettingsTarget, input: WriteProjectSettingInput): ProjectSettingsWriteResult {
    const result = writeProjectSetting(t, input, this.opts.paths, this.opts.backupDir);
    this.opts.log?.info(
      { commonDir: t.commonDir, file: input.file, sha256: input.sha256 },
      "project setting replaced by a confirmed copy",
    );
    const w = this.watched.get(t.commonDir);
    if (w) w.seen = signature(w.dir);
    return result;
  }

  /** Check every watched directory now (the timer does this every few seconds). */
  tick(): void {
    for (const w of this.watched.values()) {
      const sig = signature(w.dir);
      if (sig === w.seen) continue;
      w.seen = sig;
      this.opts.link.sendProjectSettings(w.target.commonDir, readManifest(w.dir, this.opts.paths));
    }
  }

  stop(): void {
    clearInterval(this.timer);
    this.opts.link.events.off("welcome", this.onWelcome);
  }
}
