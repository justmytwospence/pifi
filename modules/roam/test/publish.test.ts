// The snapshot's file: written whole, private, only while the owner enabled this Pi.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { project } from "../project.ts";
import { enabled, publish } from "../publish.ts";

const snap = project([], [], 1, { sourceId: "roam", label: "Pi Roam", rowsPartial: false, requestsPartial: false });

it("writes a private file whole, and nothing else stays behind", async () => {
	const dir = join(await mkdtemp(join(tmpdir(), "feed-")), "pifi-feeds");
	await publish(snap, dir);
	assert.equal((await stat(dir)).mode & 0o777, 0o700);
	assert.equal((await stat(join(dir, "roam.json"))).mode & 0o777, 0o600);
	assert.deepEqual(JSON.parse(await readFile(join(dir, "roam.json"), "utf8")), snap);
	assert.deepEqual(await readdir(dir), ["roam.json"]);
});

it("refuses a folder others may read", async () => {
	const dir = join(await mkdtemp(join(tmpdir(), "feed-")), "open");
	await mkdir(dir);
	await chmod(dir, 0o755);
	await assert.rejects(publish(snap, dir));
});

it("is enabled only by a private marker naming this Pi's data directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feed-"));
	await chmod(dir, 0o700);
	const marker = join(dir, "roam.enabled");
	assert.equal(await enabled("/data/pi", dir), false);
	await writeFile(marker, "/data/pi\n", { mode: 0o600 });
	assert.equal(await enabled("/data/pi", dir), true);
	assert.equal(await enabled("/data/other", dir), false);
	await chmod(marker, 0o644);
	assert.equal(await enabled("/data/pi", dir), false);
	const linked = await mkdtemp(join(tmpdir(), "feed-"));
	await writeFile(join(linked, "real"), "/data/pi", { mode: 0o600 });
	await symlink(join(linked, "real"), join(linked, "roam.enabled"));
	assert.equal(await enabled("/data/pi", linked), false);
});
