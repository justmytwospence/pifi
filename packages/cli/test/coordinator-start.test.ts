// @module-tag slow
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const created = vi.hoisted(() => ({
  opts: null as null | Record<string, any>,
  reloads: 0,
}));

vi.mock("@pifi/coordinator", async (orig) => {
  const real = await orig<typeof import("@pifi/coordinator")>();
  return {
    ...real,
    createCoordinator: (o: Parameters<typeof real.createCoordinator>[0]) => {
      created.opts = o;
      const c = real.createCoordinator(o);
      c.reloadConfig = async () => {
        created.reloads++;
        return {} as never;
      };
      return c;
    },
  };
});

import { coordinatorStart } from "../src/commands/coordinator.js";
import { readEndpoint } from "../src/config.js";
import { testCtx } from "./helpers.js";

async function until(fn: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 50));
  }
}

function setup(env: Record<string, string | undefined>, yaml?: string) {
  const dir = mkdtempSync(join(tmpdir(), "sy-start-"));
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  const ctx = testCtx((i, init) => fetch(i, init), { PIFI_PAIRING_ONLY: "true", ...env });
  const file = join(dir, "pifi.yaml");
  if (yaml !== undefined) {
    writeFileSync(file, yaml);
    ctx.env.PIFI_CONFIG = file;
  }
  const flags = { dataDir, listen: "127.0.0.1:0", webDist: "/nonexistent" };
  return { ctx, dir, dataDir, file, flags };
}

/** Start, run `body`, then stop with SIGTERM. */
async function started(s: ReturnType<typeof setup>, body: () => Promise<void>) {
  const done = coordinatorStart(s.ctx, s.flags);
  try {
    await until(
      () => readEndpoint(s.dataDir) !== null || s.ctx.errors.some((e) => /listening/.test(e)),
    );
    await body();
  } finally {
    process.emit("SIGTERM");
    await done;
  }
}

describe("coordinator start with pifi.yaml", () => {
  it("uses server.publicUrl from the file when the env lacks it", async () => {
    const s = setup({}, "version: 1\nserver:\n  publicUrl: https://file.example.com\n");
    await started(s, async () => {
      expect(s.ctx.errors.join("\n")).toContain("public URL https://file.example.com");
    });
  });

  it("lets the env win over the file", async () => {
    const s = setup(
      { PIFI_PUBLIC_URL: "https://env.example.com" },
      "version: 1\nserver:\n  publicUrl: https://file.example.com\n",
    );
    await started(s, async () => {
      expect(s.ctx.errors.join("\n")).toContain("public URL https://env.example.com");
    });
  });

  it("reads PIFI_OIDC_CLIENT_SECRET_FILE", async () => {
    const s = setup({});
    const secret = join(s.dir, "secret");
    writeFileSync(secret, "s3cret\n");
    s.ctx.env.PIFI_OIDC_ISSUER = "https://issuer.example.com";
    s.ctx.env.PIFI_OIDC_CLIENT_ID = "pifi";
    s.ctx.env.PIFI_OIDC_OWNER_EMAIL = "me@example.com";
    s.ctx.env.PIFI_OIDC_CLIENT_SECRET_FILE = secret;
    const { coordinatorOptions } = await import("../src/commands/coordinator.js");
    const { secretFilesEnv } = await import("@pifi/coordinator");
    const { overlay } = secretFilesEnv(s.ctx.env);
    expect(overlay.PIFI_OIDC_CLIENT_SECRET).toBe("s3cret");
    expect(coordinatorOptions(s.flags, { ...s.ctx.env, ...overlay }).oidc?.clientSecret).toBe(
      "s3cret",
    );
  });

  it("refuses a secret in the env and in its _FILE", async () => {
    const s = setup({});
    const secret = join(s.dir, "secret");
    writeFileSync(secret, "x");
    s.ctx.env.PIFI_OIDC_CLIENT_SECRET = "a";
    s.ctx.env.PIFI_OIDC_CLIENT_SECRET_FILE = secret;
    await expect(coordinatorStart(s.ctx, s.flags)).rejects.toThrow(/PIFI_OIDC_CLIENT_SECRET/);
  });

  it("warns about a broken pifi.yaml and starts", async () => {
    const s = setup({}, "version: 1\nbogus: 1\n");
    await started(s, async () => {
      expect(
        s.ctx.errors.some((e) =>
          /^pifi\.yaml: .*pifi\.yaml:\d+: .*\(starting without it\)$/.test(e),
        ),
      ).toBe(true);
      expect(created.opts?.configFile.path).toBe(s.file);
      expect(created.opts?.configFile.serverHash).toEqual(expect.any(String));
    });
  });

  it("reloads the configuration on SIGHUP", async () => {
    const s = setup({}, "version: 1\n");
    await started(s, async () => {
      created.reloads = 0;
      process.emit("SIGHUP");
      await until(() => created.reloads === 1);
    });
    // The listener is removed on stop.
    expect(process.listenerCount("SIGHUP")).toBe(0);
  });
});
