// Where the snapshot goes: one file in the owner's state folder, written whole or not at all, only while the owner
// has enabled it for this Pi. A same-OS-user boundary: no port, no token, no credential.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "./project.ts";

/** `~/.local/state/pifi-feeds`, the folder PiFi's host agent reads. */
export function feedDir(home = homedir()): string {
	return join(home, ".local", "state", "pifi-feeds");
}

/**
 * Whether the owner enabled export for this Pi: `roam.enabled` in the feed folder, a regular file of this user,
 * readable by no one else, whose one line is this Pi's data directory.
 */
export async function enabled(dataDir: string, dir = feedDir()): Promise<boolean> {
	const marker = join(dir, "roam.enabled");
	try {
		const st = await lstat(marker);
		if (!st.isFile() || (st.mode & 0o077) !== 0 || st.uid !== process.getuid?.()) return false;
		return (await readFile(marker, "utf8")).trim() === dataDir;
	} catch {
		return false;
	}
}

/** The folder, made private when missing; refused when it is a link, not this user's, or open to others. */
async function privateDir(dir: string): Promise<void> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const st = await lstat(dir);
	if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0)
		throw new Error("pifi.sessions: the feed folder must be a private folder of this user");
}

/** Writes `snapshot` as `roam.json`: a fresh 0600 file beside it, then a rename. A failed write leaves no file. */
export async function publish(snapshot: Snapshot, dir = feedDir()): Promise<void> {
	await privateDir(dir);
	const target = join(dir, `${snapshot.sourceId}.json`);
	const temp = join(dir, `.${snapshot.sourceId}.${randomBytes(8).toString("hex")}.tmp`);
	const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
	try {
		await file.writeFile(JSON.stringify(snapshot));
		await file.close();
		await rename(temp, target);
	} catch (error) {
		await file.close().catch(() => {});
		await rm(temp, { force: true });
		throw error;
	}
}
