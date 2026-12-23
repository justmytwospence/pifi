import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  access,
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type FileEntry,
  PiFiError,
  WORKSPACE_FILE_MAX_BYTES,
  type WorkspaceWriteResult,
  type WorktreeTarget,
} from "@pifi/protocol";
import { verifyWorktree } from "./git.js";

export const MAX_READ_BYTES = WORKSPACE_FILE_MAX_BYTES;

/** Bytes inspected for a NUL byte when deciding whether a file is binary. */
const BINARY_SNIFF_BYTES = 8000;

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

/** Relative path of `abs` under `root`, with `/` separators ("" for the root itself). */
function toRel(root: string, abs: string): string {
  const rel = relative(root, abs);
  return rel === "" ? "" : rel.split(sep).join("/");
}

async function realRoot(root: string): Promise<string> {
  try {
    return await realpath(root);
  } catch {
    throw new PiFiError("not_found", `Workspace not found: ${root}`);
  }
}

/**
 * Resolve `rel` inside the workspace `root`, following symlinks, and refuse anything that lands
 * outside it. An absolute `rel` is taken relative to the root ("/" and "" are the root).
 */
export async function resolveInside(root: string, rel: string): Promise<string> {
  if (rel.includes("\0")) throw new PiFiError("invalid_request", "Invalid path");
  const rootReal = await realRoot(root);
  const target = resolve(rootReal, rel.replace(/^[/\\]+/, ""));
  if (!isInside(rootReal, target)) {
    throw new PiFiError("forbidden", "Path is outside the workspace");
  }
  let real: string;
  try {
    real = await realpath(target);
  } catch (err) {
    if (errnoCode(err) === "EACCES") {
      throw new PiFiError("forbidden", `Permission denied: ${rel}`);
    }
    throw new PiFiError("not_found", `Path not found: ${rel}`);
  }
  if (!isInside(rootReal, real)) {
    throw new PiFiError("forbidden", "Path is outside the workspace");
  }
  return real;
}

/** List a directory of the workspace: directories first, then by name; `.git` is hidden. */
export async function listDir(
  root: string,
  dir: string,
): Promise<{ dir: string; entries: FileEntry[] }> {
  const rootReal = await realRoot(root);
  const abs = await resolveInside(rootReal, dir);
  const st = await stat(abs);
  if (!st.isDirectory()) throw new PiFiError("invalid_request", `Not a directory: ${dir}`);
  const relDir = toRel(rootReal, abs);
  const names = await readdir(abs);
  const entries: FileEntry[] = [];
  for (const name of names) {
    if (name === ".git") continue;
    let ls: Awaited<ReturnType<typeof lstat>>;
    try {
      ls = await lstat(join(abs, name));
    } catch {
      continue; // removed while listing
    }
    const kind: FileEntry["kind"] = ls.isSymbolicLink()
      ? "symlink"
      : ls.isDirectory()
        ? "dir"
        : "file";
    entries.push({
      name,
      path: relDir === "" ? name : `${relDir}/${name}`,
      kind,
      size: kind === "file" ? Number(ls.size) : null,
    });
  }
  entries.sort((a, b) => {
    const ad = a.kind === "dir" ? 0 : 1;
    const bd = b.kind === "dir" ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return { dir: relDir, entries };
}

/**
 * Read a regular file of the workspace (at most 1 MB); binary content comes back base64-encoded.
 * `sha256` is of the raw bytes, and `editable` says whether `writeWorkspaceFile` would accept
 * this same path now.
 */
export async function readWorkspaceFile(
  root: string,
  file: string,
): Promise<{
  path: string;
  size: number;
  encoding: "utf8" | "base64";
  content: string;
  binary: boolean;
  sha256: string;
  editable: boolean;
}> {
  const rootReal = await realRoot(root);
  const abs = await resolveInside(rootReal, file);
  const st = await stat(abs);
  if (!st.isFile()) throw new PiFiError("invalid_request", `Not a regular file: ${file}`);
  const tooLarge = (size: number) =>
    new PiFiError("too_large", "File is larger than 1 MB", { size });
  if (st.size > MAX_READ_BYTES) throw tooLarge(st.size);
  const buf = await readFile(abs);
  if (buf.length > MAX_READ_BYTES) throw tooLarge(buf.length);
  const binary = buf.subarray(0, BINARY_SNIFF_BYTES).includes(0);
  return {
    path: toRel(rootReal, abs),
    size: buf.length,
    encoding: binary ? "base64" : "utf8",
    content: buf.toString(binary ? "base64" : "utf8"),
    binary,
    sha256: sha256(buf),
    editable: textFormat(buf) !== null && (await isEditablePath(rootReal, file, abs)),
  };
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const LF = 0x0a;
const CR = 0x0d;

interface TextFormat {
  bom: boolean;
  crlf: boolean;
}

/**
 * What the editor does not show but a save has to keep. Null when the file cannot make the round
 * trip through a text field: binary, not UTF-8, or with line endings that are not all the same.
 */
function textFormat(bytes: Buffer): TextFormat | null {
  if (bytes.includes(0) || !isUtf8(bytes)) return null;
  const bom = bytes.subarray(0, 3).equals(UTF8_BOM);
  if (bom && bytes.subarray(3, 6).equals(UTF8_BOM)) return null;
  let crlf = false;
  let lf = false;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === CR) {
      if (bytes[i + 1] !== LF) return null;
      crlf = true;
      i++;
    } else if (bytes[i] === LF) {
      lf = true;
    }
  }
  return crlf && lf ? null : { bom, crlf };
}

function encodeText(text: string, format: TextFormat): Buffer {
  const body = Buffer.from(format.crlf ? text.replaceAll("\n", "\r\n") : text, "utf8");
  return format.bom ? Buffer.concat([UTF8_BOM, body]) : body;
}

/** `currentSha256` is null when the file is gone, or something else is in its place. */
function changedOnHost(file: string, currentSha256: string | null): PiFiError {
  return new PiFiError(
    "conflict",
    currentSha256 === null
      ? `${file} was removed or replaced on the host`
      : `${file} changed on the host since you opened it`,
    { currentSha256 },
  );
}

/** Errors from the file system name absolute host paths; say what they mean instead. */
function fsFailure(err: unknown, file: string): unknown {
  switch (errnoCode(err)) {
    case "ENOENT":
    case "ENOTDIR":
    case "ENAMETOOLONG":
      return changedOnHost(file, null);
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return new PiFiError("forbidden", `The host user may not change ${file}`);
    // A symlink where a file was a moment ago (O_NOFOLLOW).
    case "ELOOP":
      return new PiFiError("forbidden", `${file} is a symbolic link`);
    default:
      return err;
  }
}

const isGitName = (name: string) => name.toLowerCase() === ".git";

/** Equal but for case and Unicode form, which some file systems ignore. */
const sameName = (a: string, b: string) =>
  a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

interface EditTarget {
  /** Real path, spelled as on disk. */
  abs: string;
  stat: Stats;
  parent: Stats;
}

/**
 * Find `file` for a save. Stricter than `resolveInside`: no link is followed anywhere on the way,
 * and nothing that belongs to Git or to another checkout is reached.
 */
async function editTarget(rootReal: string, file: string): Promise<EditTarget> {
  const parts = file.split("/");
  if (file.includes("\0") || parts.some((p) => p === "" || p === "." || p === ".."))
    throw new PiFiError("invalid_request", "Not a file path inside the workspace");
  const inGit = () => new PiFiError("forbidden", "Git's own files cannot be edited here");
  if (parts.some(isGitName)) throw inGit();
  try {
    let at = rootReal;
    let st = await lstat(at);
    let parent = st;
    for (const [i, part] of parts.entries()) {
      parent = st;
      at = join(at, part);
      st = await lstat(at);
      if (st.isSymbolicLink())
        throw new PiFiError("forbidden", `${file} is, or is inside, a symbolic link`);
      if (i === parts.length - 1) break;
      if (!st.isDirectory()) throw changedOnHost(file, null);
      const nested = await lstat(join(at, ".git")).catch((err: unknown) => {
        if (errnoCode(err) === "ENOENT") return null;
        throw err;
      });
      if (nested) throw new PiFiError("forbidden", `${file} belongs to another Git checkout`);
    }
    if (!st.isFile()) throw new PiFiError("invalid_request", `Not a regular file: ${file}`);
    // With no links on the way, only the spelling can differ; keep the one on disk.
    const abs = await realpath(at);
    if (!sameName(abs, at))
      throw new PiFiError("forbidden", `${file} is, or is inside, a symbolic link`);
    if (relative(rootReal, abs).split(sep).some(isGitName)) throw inGit();
    // Replacing the file would silently separate it from its other names.
    if (st.nlink !== 1) throw new PiFiError("forbidden", `${file} has more than one hard link`);
    if (st.uid !== process.getuid?.())
      throw new PiFiError("forbidden", `${file} belongs to another user of the host`);
    await access(abs, constants.R_OK | constants.W_OK);
    await access(dirname(abs), constants.W_OK | constants.X_OK);
    return { abs, stat: st, parent };
  } catch (err) {
    throw fsFailure(err, file);
  }
}

async function isEditablePath(rootReal: string, file: string, abs: string): Promise<boolean> {
  try {
    return (await editTarget(rootReal, file)).abs === abs;
  } catch {
    return false;
  }
}

const sameInode = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

interface EditSnapshot extends EditTarget {
  bytes: Buffer;
  sha256: string;
}

/** The file and its bytes, read from the very file that was checked. */
async function editSnapshot(rootReal: string, file: string): Promise<EditSnapshot> {
  const target = await editTarget(rootReal, file);
  try {
    const handle = await open(
      target.abs,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const st = await handle.stat();
      if (!sameInode(st, target.stat)) throw changedOnHost(file, null);
      if (st.size > MAX_READ_BYTES) throw tooLargeToEdit(st.size);
      const bytes = await handle.readFile();
      if (bytes.length > MAX_READ_BYTES) throw tooLargeToEdit(bytes.length);
      return { ...target, bytes, sha256: sha256(bytes) };
    } finally {
      await handle.close();
    }
  } catch (err) {
    throw fsFailure(err, file);
  }
}

const tooLargeToEdit = (size: number) =>
  new PiFiError("too_large", "Files larger than 1 MB cannot be edited", { size });

/** Throw a conflict unless `file` is still exactly what `before` saw. */
async function assertUnchanged(
  rootReal: string,
  file: string,
  before: EditSnapshot,
): Promise<void> {
  let now: EditSnapshot;
  try {
    now = await editSnapshot(rootReal, file);
  } catch (err) {
    // It passed these checks a moment ago, so whatever fails now was changed since.
    if (err instanceof PiFiError) throw changedOnHost(file, null);
    throw err;
  }
  if (
    now.sha256 !== before.sha256 ||
    now.abs !== before.abs ||
    !sameInode(now.stat, before.stat) ||
    !sameInode(now.parent, before.parent) ||
    now.stat.mode !== before.stat.mode ||
    now.stat.gid !== before.stat.gid
  )
    throw changedOnHost(file, now.sha256);
}

/** Replace the file of `before` with `bytes` in one step, leaving nothing behind on a failure. */
async function replaceFile(
  rootReal: string,
  file: string,
  before: EditSnapshot,
  bytes: Buffer,
  beforeRename?: () => void | Promise<void>,
): Promise<void> {
  const parent = dirname(before.abs);
  // Not derived from the file's name, which may already be as long as a name can be.
  const name = `.pifi-${randomBytes(8).toString("hex")}.tmp`;
  const dir = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    const dirStat = await dir.stat();
    try {
      const tmp = await open(join(parent, name), "wx", 0o600);
      try {
        await tmp.writeFile(bytes);
        // The group first: changing it can clear mode bits.
        if ((await tmp.stat()).gid !== before.stat.gid)
          await tmp.chown(before.stat.uid, before.stat.gid);
        await tmp.chmod(before.stat.mode & 0o7777);
        await tmp.sync();
      } finally {
        await tmp.close();
      }
      await beforeRename?.();
      await assertUnchanged(rootReal, file, before);
      await rename(join(parent, name), before.abs);
    } catch (err) {
      // If the folder itself was moved, its old path no longer leads to the temporary file; the
      // open folder still does (Linux by descriptor, macOS by inode).
      for (const at of [parent, `/proc/self/fd/${dir.fd}`, `/.vol/${dirStat.dev}/${dirStat.ino}`]) {
        await rm(join(at, name), { force: true }).catch(() => {});
      }
      throw err;
    }
  } finally {
    await dir.close();
  }
}

/**
 * Save an edited text file of a worktree, if its bytes on disk are still the ones the edit started
 * from. `text` has "\n" line endings and no byte order mark, as a text field gives it; the file's
 * own CRLF convention, byte order mark and mode are kept. Writing what is already there succeeds
 * without a change, so a save whose answer was lost can be sent again. A file that is gone,
 * replaced or different is a `conflict` with `{ currentSha256: string | null }`, and is never
 * created again.
 *
 * This is not a true compare-and-swap. The file is checked once more right before the rename, but
 * a program other than PiFi that writes in the moment between the two loses its change, and one
 * that already has the file open keeps writing to the old copy. PiFi's own saves have the same gap,
 * so the caller must run them one at a time per worktree. The file on disk is a new one, without
 * the old one's extended attributes and access control lists.
 */
export async function writeWorkspaceFile(
  target: WorktreeTarget,
  input: { file: string; text: string; expectedSha256: string },
  hooks: { beforeRename?: () => void | Promise<void> } = {},
): Promise<WorkspaceWriteResult> {
  const { root } = await verifyWorktree(target);
  const { file, text, expectedSha256 } = input;
  if (text.includes("\r"))
    throw new PiFiError("invalid_request", "Text must use plain newlines, without \\r");
  if (text.includes("\0") || text.startsWith("\ufeff"))
    throw new PiFiError("invalid_request", "Text has characters that cannot be saved");
  // Half of a surrogate pair would be written as a replacement character.
  if (Buffer.from(text, "utf8").toString("utf8") !== text)
    throw new PiFiError("invalid_request", "Text is not valid Unicode");

  const before = await editSnapshot(root, file);
  const format = textFormat(before.bytes);
  const bytes = format && encodeText(text, format);
  if (bytes?.equals(before.bytes)) return { sha256: before.sha256, size: bytes.length };
  if (before.sha256 !== expectedSha256) throw changedOnHost(file, before.sha256);
  if (!bytes)
    throw new PiFiError(
      "invalid_request",
      `${file} is not UTF-8 text with one kind of line ending, so it cannot be edited here`,
    );
  if (bytes.length > MAX_READ_BYTES) throw tooLargeToEdit(bytes.length);
  try {
    await replaceFile(root, file, before, bytes, hooks.beforeRename);
  } catch (err) {
    throw fsFailure(err, file);
  }
  return { sha256: sha256(bytes), size: bytes.length };
}
