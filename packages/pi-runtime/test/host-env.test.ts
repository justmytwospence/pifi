// @module-tag slow
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { childEnv, HOST_ONLY_ENV } from "../src/host-env.js";
import { PiRpcProcess } from "../src/rpc-process.js";

const fakePi = fileURLToPath(new URL("./fixtures/fake-rpc-pi.mjs", import.meta.url));
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  vi.unstubAllEnvs();
});

it("leaves the host-only variables out of a child's environment", () => {
  const env = childEnv(
    { PIFI_HOST_CONFIG: "/etc/pifi/host.json", EXTRA: "1", HOME: undefined },
    {
      PIFI_HOST_ENROLL_SECRET: "s".repeat(40),
      PIFI_OIDC_CLIENT_SECRET: "oidc",
      PIFI_COORDINATOR_URL: "https://pifi.example",
      HOME: "/home/me",
      PATH: "/usr/bin",
    },
  );
  expect(env).toEqual({
    PIFI_COORDINATOR_URL: "https://pifi.example",
    PATH: "/usr/bin",
    EXTRA: "1",
  });
  for (const name of HOST_ONLY_ENV) expect(env).not.toHaveProperty(name);
});

it("does not hand the enrollment secret to a Pi the host starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pifi-hostenv-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "env.json");
  const bin = join(dir, "pi");
  writeFileSync(
    bin,
    `#!/bin/sh\n"${process.execPath}" -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.env))' "${out}"\nexec "${process.execPath}" "${fakePi}" "$@"\n`,
  );
  chmodSync(bin, 0o755);
  vi.stubEnv("PIFI_HOST_ENROLL_SECRET", "s".repeat(40));
  vi.stubEnv("PIFI_HOST_CONFIG", join(dir, "host.json"));
  const p = await PiRpcProcess.start({ piBin: bin, cwd: dir, env: { KEPT: "yes" } });
  cleanup.push(() => p.kill("SIGKILL"));
  await vi.waitFor(() => expect(() => readFileSync(out, "utf8")).not.toThrow());
  const seen = JSON.parse(readFileSync(out, "utf8"));
  expect(seen.KEPT).toBe("yes");
  expect(seen).not.toHaveProperty("PIFI_HOST_ENROLL_SECRET");
  expect(seen).not.toHaveProperty("PIFI_HOST_CONFIG");
});
