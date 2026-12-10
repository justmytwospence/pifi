// @module-tag slow
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PiRpcProcess } from "../src/rpc-process.js";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

// A subagent's Pi or a `pi` run from a shell tool must not connect to its parent's session:
// a second bridge hello on the session's socket takes the binding from the session's own Pi.
it("a process started from a bridged Pi does not inherit the bridge's socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pifi-inherit-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const p = await PiRpcProcess.start({
    piBin: process.env.PIFI_PI_BIN ?? "pi",
    cwd: dir,
    runtimeDir: dir,
    bridge: true,
    env: { PI_CODING_AGENT_DIR: join(dir, "agent"), PIFI_POLICY_REQUIRED: "0" },
  });
  cleanup.push(() => p.close());
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no bridge hello")), 30_000);
    p.once("bridge_features", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const result = await p.request<{ output: string; exitCode: number }>({
    type: "bash",
    command: "env | grep -c '^PIFI_' || true",
  });
  expect(result.output.trim()).toBe("0");
});
