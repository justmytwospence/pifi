import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOST_ACTIVITY_MAX_BYTES } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandRouter, type CommandRouterOptions } from "../src/commands.js";
import { HostDb } from "../src/db/index.js";
import { readHostActivity } from "../src/host-activity.js";
import { silentLogger } from "../src/logger.js";

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  homedir: vi.fn(),
  hostname: () => "isolated-fixture-host",
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

const fixture = JSON.parse(
  readFileSync(new URL("../../protocol/test/fixtures/host-activity.json", import.meta.url), "utf8"),
);
const now = fixture.sampledAt;
const hostKey = createHash("sha256").update("isolated-fixture-host").digest("hex").slice(0, 16);
let home: string;
let file: string;

beforeEach(async () => {
  // realpath avoids macOS's trusted /var symlink in the temp path.
  home = await realpath(await mkdtemp(join(tmpdir(), "pifi-host-activity-")));
  vi.mocked(homedir).mockReturnValue(home);
  file = join(home, ".cache", "pi-host-activity", "v1", hostKey, "current.json");
  await mkdir(dirname(file), { mode: 0o700, recursive: true });
  vi.mocked(open).mockClear();
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function write(view: unknown = fixture) {
  await writeFile(file, JSON.stringify(view), { mode: 0o600 });
}

describe("private host activity reader", () => {
  it("distinguishes a missing file, a fresh empty view, and stale reports in both clock directions", async () => {
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await write();
    for (const clock of [now, now + 15_000, now - 2000]) {
      await expect(readHostActivity(clock)).resolves.toEqual({
        state: "available",
        view: fixture,
        ageMs: Math.max(0, clock - now),
      });
    }
    for (const clock of [now + 15_001, now - 2001]) {
      await expect(readHostActivity(clock)).resolves.toEqual({ state: "stale" });
    }
    const empty = { ...fixture, jobs: [] };
    await write(empty);
    await expect(readHostActivity(now)).resolves.toEqual({
      state: "available",
      view: empty,
      ageMs: 0,
    });
  });

  it("rejects unsafe ancestors, symlinks, hard links and nonprivate modes", async () => {
    await write();
    const dir = dirname(file);
    await chmod(dir, 0o755);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await chmod(dir, 0o700);
    await chmod(file, 0o644);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await chmod(file, 0o600);
    const other = join(dir, "other.json");
    await link(file, other);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await rm(file);
    await symlink(other, file);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await rm(file);
    await rename(other, file);
    await rename(dir, `${dir}-other`);
    await symlink(`${dir}-other`, dir);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
  });

  it("hides malformed and oversize data and opens only the current file", async () => {
    await write({ ...fixture, jobs: [{ ...fixture.jobs[0], command: "not-for-clients" }] });
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await writeFile(file, "{not JSON");
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    await writeFile(file, JSON.stringify(fixture).padEnd(HOST_ACTIVITY_MAX_BYTES + 1));
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    expect(vi.mocked(open).mock.calls.map(([path]) => path)).toEqual([file, file, file]);
  });

  it("shares only overlapping reads and retains no data after they settle", async () => {
    await write();
    const result = { state: "available", view: fixture, ageMs: 0 };
    await expect(Promise.all([readHostActivity(now), readHostActivity(now)])).resolves.toEqual([
      result,
      result,
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    await rm(file);
    await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("measures age after delayed I/O", async () => {
    await write();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 15_000);
    const original = vi.mocked(open).getMockImplementation()!;
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      clock.mockReturnValue(now + 15_001);
      return original(...args);
    });
    try {
      await expect(readHostActivity()).resolves.toEqual({ state: "stale" });
    } finally {
      clock.mockRestore();
    }
  });

  it("times out shared reads without holding general read slots or starting more I/O", async () => {
    await write();
    const original = vi.mocked(open).getMockImplementation()!;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      await blocked;
      return original(...args);
    });
    const db = new HostDb(":memory:");
    try {
      db.migrate();
      const router = new CommandRouter({
        db,
        log: silentLogger(),
        sendReceipt: vi.fn(),
        supervisor: {
          providers: async () => ["ready"],
        } as unknown as CommandRouterOptions["supervisor"],
        workspaces: {} as CommandRouterOptions["workspaces"],
        dispatcher: {} as CommandRouterOptions["dispatcher"],
      });
      const reads = Array.from({ length: 10 }, (_, i) =>
        router.handle(`activity-${i}`, { type: "host.activity" }),
      );
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
      await expect(router.handle("providers", { type: "host.providers" })).resolves.toMatchObject({
        ok: true,
      });
      const results = await Promise.all(reads);
      expect(results.every((r) => (r.result as { state: string }).state === "unavailable")).toBe(
        true,
      );
      await expect(readHostActivity(now)).resolves.toEqual({ state: "unavailable" });
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await vi.waitFor(async () => {
        expect(await readHostActivity(now)).toMatchObject({ state: "available" });
      });
      db.close();
    }
  }, 8000);

  it("answers a command directly without a durable receipt, even on retry or bad arguments", async () => {
    const db = new HostDb(":memory:");
    try {
      db.migrate();
      const sendReceipt = vi.fn();
      const router = new CommandRouter({
        db,
        log: silentLogger(),
        sendReceipt,
        supervisor: {} as CommandRouterOptions["supervisor"],
        workspaces: {} as CommandRouterOptions["workspaces"],
        dispatcher: {} as CommandRouterOptions["dispatcher"],
      });
      const view = { ...fixture, sampledAt: Date.now() };
      await write(view);
      const command = { type: "host.activity" };
      const first = await router.handle("read", command);
      expect(first).toMatchObject({
        commandId: "read",
        ok: true,
        result: { state: "available", view },
      });
      expect((first.result as { ageMs: number }).ageMs).toBeGreaterThanOrEqual(0);
      expect(sendReceipt).toHaveBeenLastCalledWith(first);
      await rm(file);
      await expect(router.handle("read", command)).resolves.toMatchObject({
        result: { state: "unavailable" },
      });
      await expect(
        router.handle("invalid", { ...command, path: "/secret" }),
      ).resolves.toMatchObject({
        error: { code: "invalid_request", message: "Invalid host activity command." },
      });
      expect(db.all("SELECT command_id FROM receipts")).toEqual([]);
      expect(db.all("SELECT * FROM outbox")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
