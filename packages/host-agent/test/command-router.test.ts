import { join } from "node:path";
import type { Receipt } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { CommandRouter } from "../src/commands.js";
import { type HostDb, openHostDb } from "../src/db/index.js";
import { silentLogger } from "../src/logger.js";
import { sleep, tempDir } from "./helpers.js";

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function router(supervisor: object, workspaces: object): CommandRouter {
  const dir = tempDir();
  const db: HostDb = openHostDb(join(dir.path, "host.db"));
  cleanups.push(() => {
    db.close();
    dir.cleanup();
  });
  return new CommandRouter({
    db,
    supervisor: supervisor as any,
    dispatcher: {} as any,
    workspaces: workspaces as any,
    log: silentLogger(),
    sendReceipt: () => {},
  });
}

describe("CommandRouter lanes", () => {
  it("routes adapter inspection independently and serializes reload on the control lane", async () => {
    const gate = deferred<void>();
    const calls: string[] = [];
    const r = router(
      {
        reloadAdapters: async (id: string) => {
          calls.push(`reload ${id}`);
          await gate.promise;
          return { ok: true, generation: "new" };
        },
        sessionAdapters: (id: string) => {
          calls.push(`inspect ${id}`);
          return { generation: "old" };
        },
        adapterAction: async (...args: unknown[]) => {
          calls.push(JSON.stringify(args));
          return { ok: true };
        },
      },
      {},
    );
    const reload = r.handle("reload", { type: "session.reloadAdapters", sessionId: "ses_1" });
    const inspection = await r.handle("inspection", {
      type: "session.adapters",
      sessionId: "ses_1",
    });
    expect(inspection).toMatchObject({ ok: true, result: { generation: "old" } });
    expect(calls).toContain("inspect ses_1");
    gate.resolve();
    expect(await reload).toMatchObject({ ok: true, result: { generation: "new" } });
    expect(
      await r.handle("action", {
        type: "session.adapterAction",
        sessionId: "ses_1",
        adapterId: "a",
        actionId: "go",
        payload: {},
        generation: "123e4567-e89b-42d3-a456-426614174000",
      }),
    ).toMatchObject({ ok: true });
    expect(calls).toContain(
      JSON.stringify(["ses_1", "a", "go", {}, "123e4567-e89b-42d3-a456-426614174000"]),
    );
  });

  it("a slow read does not block other reads", async () => {
    const slow = deferred<unknown[]>();
    const r = router(
      { importable: () => slow.promise, readNative: async () => ({ items: [] }) },
      {},
    );
    let slowDone = false;
    const first = r.handle("c1", { type: "session.importable" }).then((x) => {
      slowDone = true;
      return x;
    });
    const second = await r.handle("c2", { type: "session.readNative", sessionFile: "x" });
    expect(second.ok).toBe(true);
    expect(slowDone).toBe(false);
    slow.resolve([]);
    expect((await first).ok).toBe(true);
  });

  it("mutations queue per checkout", async () => {
    const gate = deferred<void>();
    const order: string[] = [];
    const r = router(
      {},
      {
        create: async (checkoutPath: string) => {
          await gate.promise;
          order.push(`create ${checkoutPath}`);
          return { path: `${checkoutPath}/.worktrees/b`, setupDone: Promise.resolve() };
        },
        remove: async (path: string, checkoutPath: string) => {
          order.push(`remove ${checkoutPath}`);
          return { ok: true, path };
        },
      },
    );
    const remove = (id: string, checkoutPath: string): Promise<Receipt> =>
      r.handle(id, {
        type: "workspace.remove",
        path: `${checkoutPath}/.worktrees/b`,
        checkoutPath,
        base: null,
        force: { dirty: false, unmerged: false },
      });
    const created = r.handle("c1", {
      type: "workspace.create",
      checkoutPath: "/a",
      branch: "b",
      base: "main",
      setupCommand: null,
    });
    const removedB = remove("c2", "/b");
    const removedA = remove("c3", "/a");
    expect((await removedB).ok).toBe(true);
    await sleep(50);
    expect(order).toEqual(["remove /b"]);
    gate.resolve();
    expect((await created).ok).toBe(true);
    expect((await removedA).ok).toBe(true);
    expect(order).toEqual(["remove /b", "create /a", "remove /a"]);
  });
});

describe("workspace tools", () => {
  const target = { path: "/nowhere/wt", checkoutPath: "/nowhere", branch: "main" };
  const rows = (r: CommandRouter) =>
    JSON.stringify(
      (r as unknown as { opts: { db: HostDb } }).opts.db.all("SELECT json FROM receipts"),
    );

  it("keeps neither what was searched for nor what was typed in its receipts", async () => {
    const r = router({}, {});
    await r.handle("c1", {
      type: "workspace.search",
      path: "/nowhere",
      query: "private-query",
      caseSensitive: false,
    });
    expect(rows(r)).toBe("[]");
    const saved = await r.handle("c2", {
      type: "workspace.writeFile",
      target,
      file: "a.ts",
      text: "private-text",
      expectedSha256: "a".repeat(64),
    });
    expect(saved.ok).toBe(false);
    expect(rows(r)).toContain("c2");
    expect(rows(r)).not.toContain("private");
  });

  it("answers a save the host died in with an error, and does not run it again", async () => {
    const r = router({}, {});
    const { db } = (r as unknown as { opts: { db: HostDb } }).opts;
    db.run("INSERT INTO receipts (command_id, json, created_at) VALUES (?, ?, ?)", [
      "c1",
      JSON.stringify({ commandId: "c1", pending: true, type: "workspace.writeFile" }),
      new Date().toISOString(),
    ]);
    expect(r.recoverPending()).toBe(1);
    expect(r.storedReceipt("c1")).toMatchObject({ ok: false, error: { code: "internal" } });
  });
});

describe("session.fork", () => {
  it("does not wait behind the source session's own lane", async () => {
    const held = deferred<void>();
    const r = router(
      {
        prompt: async () => {
          // A slash command whose dialog waits for an answer, or a compaction.
          await held.promise;
          return { disposition: "handled" };
        },
        forkTo: async (id: string, cwd: string) => ({ sessionId: `fork of ${id}`, cwd }),
      },
      {},
    );
    const prompt = r.handle("prompt", {
      type: "session.prompt",
      sessionId: "ses_1",
      text: "/approvals",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    const fork = await Promise.race([
      r.handle("fork", { type: "session.fork", sessionId: "ses_1", cwd: "/w", toolCallId: "t" }),
      sleep(1000).then(() => "waited"),
    ]);
    expect(fork).toMatchObject({ ok: true, result: { sessionId: "fork of ses_1" } });
    held.resolve();
    await prompt;
  });
});
