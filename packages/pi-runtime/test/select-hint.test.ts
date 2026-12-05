// @module-tag slow
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type SelectHint, wrapSelect } from "../src/bridge/select-hint.js";
import { PiRpcProcess } from "../src/rpc-process.js";
import type { PiUiRequest } from "../src/types.js";

const fakePi = fileURLToPath(new URL("./fixtures/fake-rpc-pi.mjs", import.meta.url));
chmodSync(fakePi, 0o755);

const procs: PiRpcProcess[] = [];
const dirs: string[] = [];

async function startFake(): Promise<PiRpcProcess> {
  const cwd = mkdtempSync(join(tmpdir(), "sy-selecthint-"));
  dirs.push(cwd);
  const p = await PiRpcProcess.start({ piBin: fakePi, cwd, bridge: true, runtimeDir: cwd });
  procs.push(p);
  for (let i = 0; i < 100 && !p.bridgeConnected; i++) await new Promise((r) => setTimeout(r, 20));
  return p;
}

afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const options = ["low", "medium", "high"];

async function select(p: PiRpcProcess, hint: "before" | "after" | "none", initial?: string) {
  const requestId = `r-${hint}`;
  const seen = new Promise<PiUiRequest>((resolve) =>
    p.on("ui_request", (r: PiUiRequest) => r.id === requestId && resolve(r)),
  );
  await p.request({
    type: "fake_select",
    requestId,
    title: "Implementation effort",
    options,
    initial,
    hint,
  });
  return seen;
}

describe("a select's initial over RPC", () => {
  it("pairs the bridge's hint with the request, in either order", async () => {
    const p = await startFake();
    expect(p.bridgeConnected).toBe(true);
    expect(await select(p, "before", "high")).toMatchObject({ initial: "high", options });
    expect(await select(p, "after", "medium")).toMatchObject({ initial: "medium", options });
  });

  it("sends a select on without a hint after a short wait", async () => {
    const p = await startFake();
    const r = await select(p, "none");
    expect(r).toMatchObject({ method: "select", options });
    expect(r).not.toHaveProperty("initial");
  });
});

describe("wrapSelect", () => {
  it("reports each select's initial before it opens, once per ui", async () => {
    const hints: SelectHint[] = [];
    const calls: unknown[][] = [];
    const ui = {
      select: async (...args: unknown[]) => {
        calls.push(args);
        return "high";
      },
    };
    wrapSelect(ui, (h) => hints.push(h));
    wrapSelect(ui, (h) => hints.push(h));
    await expect(ui.select("Effort", options, { initial: "high" })).resolves.toBe("high");
    await ui.select("Effort", options, { initial: "nope" });
    await ui.select("Effort", options);
    expect(hints.map((h) => h.initial)).toEqual(["high", null, null]);
    expect(calls[0]).toEqual(["Effort", options, { initial: "high" }]);
  });
});
