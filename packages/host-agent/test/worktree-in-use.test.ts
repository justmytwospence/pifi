// @module-tag slow
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { terminalSupport } from "@pifi/pi-runtime";
import type { HostEvent } from "@pifi/protocol";
import { makeRepo, skipRealPi, type TempRepo } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cwdUsers } from "../src/cwd-users.js";
import { type HostHarness, sleep, startCommand, startHarness } from "./helpers.js";

/** This host can see every process: macOS, or Linux whose pid 1 is the host's init. */
function seesEveryProcess(): boolean {
  if (process.platform === "darwin") return true;
  try {
    return ["systemd", "init"].includes(readFileSync("/proc/1/comm", "utf8").trim());
  } catch {
    return false;
  }
}

const isIdle = (sessionId: string) => (e: HostEvent) =>
  e.type === "session.updated" && e.sessionId === sessionId && (e.data as any).runtime === "idle";

describe.skipIf(skipRealPi || !terminalSupport().ok || !seesEveryProcess())(
  "who works in a worktree, with a PiFi session in it",
  () => {
    let h: HostHarness;
    let repo: TempRepo;
    const children: ChildProcess[] = [];
    beforeAll(async () => {
      h = await startHarness({ terminalSessions: true });
      repo = makeRepo();
    });
    afterAll(async () => {
      for (const c of children) c.kill("SIGKILL");
      await h?.dispose();
      repo?.cleanup();
    });

    const inUse = async () =>
      (
        (await h.coord.ok({
          type: "workspace.status",
          path: repo.path,
          base: null,
          inUse: true,
        })) as { inUse?: string | null }
      ).inUse;

    it("an idle session's Pi and its holder are not a program working there; another one is", async () => {
      const id = `ses_inuse${Date.now()}`;
      await h.coord.ok(startCommand(id, repo.path));
      await h.coord.waitEvent(isIdle(id), 30000, "idle");
      // The holder reports Pi's pid shortly after it starts.
      const end = Date.now() + 10000;
      let who = await inUse();
      while (who !== null && Date.now() < end) {
        await sleep(200);
        who = await inUse();
      }
      expect(who).toBeNull();
      // Without leaving PiFi's own Pi out, it would count.
      expect((await cwdUsers(repo.path))?.length).toBeGreaterThan(0);
      const other = spawn("sleep", ["30"], { cwd: repo.path, stdio: "ignore" });
      children.push(other);
      await sleep(300);
      expect(await inUse()).toBe(`sleep (pid ${other.pid})`);
    });
  },
);
