import { z } from "zod";
import { Sha256 } from "./media.js";

/**
 * Per-project Pi plugin settings (pi-plugins' "Project settings" guide): one host-owned directory
 * per main checkout, `<agent dir>/projects/home/<path under $HOME>/` or `projects/root/<path>/`.
 * The files are opaque to PiFi: hosts report a manifest (name, size, sha256), never contents, and
 * copy one file between hosts only on a confirmed request.
 */

/** Host feature: the host answers `projectSettings.watch`, `.read` and `.write`, and sends `projectSettings` frames. */
export const PROJECT_SETTINGS_FEATURE = "projectSettings.v1";

/** Files listed per directory; more are dropped and the manifest is marked truncated. */
export const PROJECT_SETTINGS_MAX_FILES = 64;
/** Files larger than this are listed without a hash. */
export const PROJECT_SETTINGS_HASH_MAX_BYTES = 4 * 1024 * 1024;
/** Largest file the copy action moves between hosts. */
export const PROJECT_SETTINGS_COPY_MAX_BYTES = 256 * 1024;
/** Checkouts one `projectSettings.watch` names. */
export const PROJECT_SETTINGS_MAX_WATCH = 1000;

/** A plain file name in the settings directory: no folders, no leading dot. */
export const ProjectSettingsFileName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/);

export const ProjectSettingsFile = z.object({
  name: ProjectSettingsFileName,
  size: z.number().int().nonnegative(),
  /** Null when the file is too large to hash or could not be read. */
  sha256: Sha256.nullable(),
});
export type ProjectSettingsFile = z.infer<typeof ProjectSettingsFile>;

/** What a host has in one project's settings directory. A missing directory has no files. */
export const ProjectSettingsManifest = z.object({
  /** The directory on the host (display only; `~` stands for the host user's home). */
  dir: z.string().max(4096),
  files: z.array(ProjectSettingsFile).max(PROJECT_SETTINGS_MAX_FILES),
  truncated: z.boolean().optional(),
});
export type ProjectSettingsManifest = z.infer<typeof ProjectSettingsManifest>;

/** A checkout the host reports settings for: its key (`commonDir`) and its main worktree. */
export const ProjectSettingsTarget = z.strictObject({
  commonDir: z.string().min(1).max(4096),
  root: z.string().min(1).max(4096),
});
export type ProjectSettingsTarget = z.infer<typeof ProjectSettingsTarget>;

export const ProjectSettingsReport = z.object({
  commonDir: z.string(),
  settings: ProjectSettingsManifest,
});
export type ProjectSettingsReport = z.infer<typeof ProjectSettingsReport>;

export const ProjectSettingsWatchResult = z.object({ reports: z.array(ProjectSettingsReport) });
export type ProjectSettingsWatchResult = z.infer<typeof ProjectSettingsWatchResult>;

export const ProjectSettingsReadResult = z.object({
  size: z.number().int().nonnegative().max(PROJECT_SETTINGS_COPY_MAX_BYTES),
  sha256: Sha256,
  contentBase64: z.string(),
});
export type ProjectSettingsReadResult = z.infer<typeof ProjectSettingsReadResult>;

export const ProjectSettingsWriteResult = z.object({ settings: ProjectSettingsManifest });
export type ProjectSettingsWriteResult = z.infer<typeof ProjectSettingsWriteResult>;

/**
 * `POST /api/projects/:id/pi-settings/copy`: replace one file in the target checkout's host
 * directory with the source host's copy. Both hashes are what the person confirmed: the copy is
 * refused when either side changed since.
 */
export const CopyProjectSettingRequest = z.strictObject({
  file: ProjectSettingsFileName,
  fromCheckoutId: z.string().min(1),
  toCheckoutId: z.string().min(1),
  sourceSha256: Sha256,
  /** The target's current hash, or null when the target has no such file. */
  targetSha256: Sha256.nullable(),
});
export type CopyProjectSettingRequest = z.infer<typeof CopyProjectSettingRequest>;
