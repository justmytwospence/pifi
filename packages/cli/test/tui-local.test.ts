// @module-tag slow
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tuiCommand } from "../src/commands/tui.js";

const connection = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  conn: { url: "http://coordinator", credential: null },
}));
vi.mock("../src/context.js", () => ({ connect: () => connection }));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pifi-tui-"));
  dirs.push(dir);
  return { dir };
}

describe("tui on this machine", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  });

  it("attaches locally without the coordinator when the holder is on this machine", async () => {
    const f = fixture();
    mkdirSync(join(f.dir, "runtime"));
    const socketPath = join(f.dir, "runtime", "term-0000abcd.sock");
    const srv = createServer((s) => s.destroy());
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(socketPath, () => r()));
    writeFileSync(`${socketPath}.session`, "ses_local");
    connection.api.get.mockReset().mockRejectedValue(new Error("coordinator unreachable"));
    connection.api.post.mockReset();
    const run = vi.fn().mockResolvedValue({ reason: "detached" });
    const err = vi.fn();
    const env = {
      PIFI_STATE_DIR: f.dir,
      XDG_STATE_HOME: f.dir,
      PIFI_URL: "http://unreachable.invalid",
    };
    // `q` at the menu after Ctrl+] closes the view.
    const q = async () => "q";
    await tuiCommand({ err, env } as any, "ses_local", {}, run, q);
    expect(run).toHaveBeenCalledOnce();
    const opts = run.mock.calls[0]![0];
    expect(opts.local).toEqual({ socketPath });
    expect(opts.coordinatorUrl).toBeUndefined();
    expect(opts.viewer).toMatchObject({ clientId: null, auto: false });
    expect(connection.api.get).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledWith("Detached; the session keeps running.");

    // Another session's marker, or none, goes through the coordinator as before.
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "T", runtime: "idle", terminal: true, archivedAt: null });
    run.mockClear();
    await tuiCommand({ err, env } as any, "ses_other", {}, run, q);
    expect(connection.api.get).toHaveBeenCalled();
    expect(run.mock.calls[0]![0]).toMatchObject({ sessionId: "ses_other" });
  });
});
