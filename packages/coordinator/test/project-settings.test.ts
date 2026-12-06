// @module-tag slow
import type { Checkout, HostCommand, Project } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  enrollDevice,
  enrollHost,
  FakeHost,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const FEATURES = ["projectSettings.v1"];

let t: TestCoordinator | undefined;
const hosts: FakeHost[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  await t?.cleanup();
  t = undefined;
});

function project(): Project {
  const now = new Date().toISOString();
  return {
    id: "prj_1",
    name: "app",
    repoIdentity: "github.com/me/app",
    defaultProfileId: null,
    defaultHostId: null,
    maxConcurrentRuns: 1,
    automationEnabled: false,
    setupCommand: null,
    checks: [],
    workspaceSharing: "single_writer",
    worktreeDir: ".worktrees",
    ensureSessions: false,
    removeLanded: false,
    createdAt: now,
    updatedAt: now,
  };
}

function checkout(id: string, hostId: string, path = "/Users/me/Projects/app"): Checkout {
  return {
    id,
    projectId: "prj_1",
    hostId,
    path,
    commonDir: `${path}/.git`,
    defaultBranch: "main",
    createdAt: new Date().toISOString(),
  };
}

const manifest = (sha: string | null) => ({
  dir: "~/.pi/agent/projects/home/Projects/app",
  files: sha ? [{ name: "tool-gate.json", size: 10, sha256: sha }] : [],
});

async function host(name: string, sha: string | null, features = FEATURES) {
  const creds = await enrollHost(t!, name);
  const h = new FakeHost(t!.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
  hosts.push(h);
  let current = sha;
  h.handler = (cmd: HostCommand) => {
    if (cmd.type === "projectSettings.watch")
      return {
        reports: cmd.checkouts.map((c) => ({
          commonDir: c.commonDir,
          settings: manifest(current),
        })),
      };
    if (cmd.type === "projectSettings.read")
      return { size: 2, sha256: current, contentBase64: Buffer.from("{}").toString("base64") };
    if (cmd.type === "projectSettings.write") {
      if (cmd.expectedSha256 !== current)
        return { __error: { code: "conflict", message: "changed on this host" } };
      current = cmd.sha256;
      return { settings: manifest(current) };
    }
    return null;
  };
  return { h, hostId: creds.hostId, open: () => h.open({ features }) };
}

const settingsOf = (id: string) => t!.c.store.checkouts.get(id)?.piSettings;
const watches = (h: FakeHost) =>
  h.commands.filter((c) => c.command.type === "projectSettings.watch");

describe("per-project Pi settings", () => {
  it("asks connected hosts for their checkouts' manifests and records changes", async () => {
    t = await startCoordinator();
    const mac = await host("mac", A);
    const old = await host("old", A, []);
    t.c.store.putProject(project());
    t.c.store.putCheckout(checkout("chk_mac", mac.hostId));
    t.c.store.putCheckout(checkout("chk_old", old.hostId));
    await mac.open();
    await old.open();
    await until(() => settingsOf("chk_mac")?.files[0]?.sha256 === A);
    expect(watches(mac.h)[0]!.command).toEqual({
      type: "projectSettings.watch",
      checkouts: [{ commonDir: "/Users/me/Projects/app/.git", root: "/Users/me/Projects/app" }],
    });
    // A host without the feature is never asked and keeps no report.
    expect(watches(old.h)).toHaveLength(0);
    expect(settingsOf("chk_old")).toBeUndefined();

    mac.h.sendRaw({
      type: "projectSettings",
      commonDir: "/Users/me/Projects/app/.git",
      settings: manifest(B),
    });
    await until(() => settingsOf("chk_mac")?.files[0]?.sha256 === B);

    // A new checkout on that host is added to its watch list.
    t.c.store.putCheckout(checkout("chk_mac2", mac.hostId, "/Users/me/Projects/other"));
    await until(() => watches(mac.h).length === 2);
    expect((watches(mac.h)[1]!.command as { checkouts: unknown[] }).checkouts).toHaveLength(2);
  });

  it("copies a file only for a browser, between hosts, when both hashes still match", async () => {
    t = await startCoordinator();
    const mac = await host("mac", A);
    const nuc = await host("nuc", B);
    t.c.store.putProject(project());
    t.c.store.putCheckout(checkout("chk_mac", mac.hostId));
    t.c.store.putCheckout(checkout("chk_nuc", nuc.hostId));
    await mac.open();
    await nuc.open();
    await until(() => settingsOf("chk_nuc")?.files[0]?.sha256 === B);
    const body = {
      file: "tool-gate.json",
      fromCheckoutId: "chk_mac",
      toCheckoutId: "chk_nuc",
      sourceSha256: A,
      targetSha256: B,
    };
    const path = "/api/projects/prj_1/pi-settings/copy";

    // A token device (what a session could read from disk) may not copy grants.
    const cli = await t.admin("POST", path, body);
    expect(cli.status).toBe(403);

    const { cookie } = await enrollDevice(t, "browser");
    const browser = (b: unknown) =>
      t!.api("POST", path, {
        cookie: cookie!,
        body: b,
        headers: { origin: t!.c.config.publicUrl, "x-pifi-request": "1" },
      });

    // The source changed since the comparison: nothing is written.
    const stale = await browser({ ...body, sourceSha256: C });
    expect(stale.status).toBe(409);
    expect(nuc.h.commands.some((c) => c.command.type === "projectSettings.write")).toBe(false);

    // Same host on both sides is refused.
    const same = await browser({ ...body, toCheckoutId: "chk_mac" });
    expect(same.status).toBe(400);

    const ok = await browser(body);
    expect(ok.status).toBe(200);
    expect(ok.body.piSettings.files[0].sha256).toBe(A);
    const write = nuc.h.commands.find((c) => c.command.type === "projectSettings.write")!;
    expect(write.command).toMatchObject({
      checkout: { commonDir: "/Users/me/Projects/app/.git", root: "/Users/me/Projects/app" },
      file: "tool-gate.json",
      expectedSha256: B,
      contentBase64: Buffer.from("{}").toString("base64"),
    });
    expect(settingsOf("chk_nuc")?.files[0]?.sha256).toBe(A);

    // The target changed since: the host refuses and the coordinator passes it on.
    const again = await browser({ ...body, targetSha256: C, sourceSha256: A });
    expect(again.status).toBe(409);
  });
});
