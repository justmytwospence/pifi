// The plugin on a real Pi Roam server: it lists what the machine's owner sees, as them, page by page, without waking a
// session; it refuses anyone else; it writes only while the owner enabled this Pi.
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	person,
	type TestServer,
	type TestThings,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { Publish } from "../contract.ts";
import type { Snapshot } from "../project.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FEEDS = join(homedir(), ".local", "state", "pifi-feeds");
const SESSIONS = 60;

let t: TestServer;
let things: TestThings;
let me: Awaited<ReturnType<typeof owner>>;
let dataDir: string;

async function refreshAs(who: typeof me): Promise<void> {
	const client = await t.client(who, context);
	await client.root(async (root) => {
		const pub = await root.get(Publish, {});
		await pub.refresh({}, context);
	}, context);
}
const read = async (): Promise<Snapshot> => JSON.parse(await readFile(join(FEEDS, "roam.json"), "utf8"));
const enable = async (dir: string) => {
	await mkdir(FEEDS, { recursive: true, mode: 0o700 });
	await chmod(FEEDS, 0o700);
	await writeFile(join(FEEDS, "roam.enabled"), `${dir}\n`, { mode: 0o600 });
	await chmod(join(FEEDS, "roam.enabled"), 0o600);
};
const workers = async () =>
	Object.keys((await (await t.host.registry(ServerRuntime, context)).value.runner(context))?.state() ?? {}).length;

before(async () => {
	t = await testServer({ plugins: [ROOT] }, context);
	things = await thingsStore(t.host, context);
	me = await owner(t, context);
	dataDir = (await t.host.registry(ServerRuntime, context)).value.dataDir;
	for (let i = 0; i < SESSIONS; i++)
		await things.makeWorkspace(
			{
				kind: "pi.sessions.session" as never,
				workspace: things.pi,
				name: `Session ${String(i).padStart(2, "0")}`,
				input: {},
				by: { kind: "person", person: me.person },
			},
			context,
		);
});
after(async () => {
	await t?.close(context);
});

it("writes nothing until the owner enables this Pi", async () => {
	await rm(FEEDS, { recursive: true, force: true });
	await refreshAs(me);
	await assert.rejects(read());
	await enable("/some/other/pi");
	await refreshAs(me);
	await assert.rejects(read());
});

it("lists every session the owner sees, past one page, without waking a worker", async () => {
	await enable(dataDir);
	const before = await workers();
	await refreshAs(me);
	const snap = await read();
	assert.equal(snap.rows.length, SESSIONS);
	assert.equal(snap.partial, false);
	assert.ok(snap.rows.every((r) => r.status === "idle" && r.waiting === 0));
	assert.ok(snap.rows.some((r) => r.title === "Session 59"));
	assert.equal(await workers(), before);
});

it("refuses anyone but the machine's owner, another owner included", async () => {
	const bo = await person(t, { name: "Bo", in: [things.pi], role: "admin" }, context);
	await assert.rejects(refreshAs(bo));
	const cy = await person(t, { name: "Cy" }, context);
	await things.setOwner({ person: cy.person, owner: true }, context);
	await assert.rejects(refreshAs(cy));
});
