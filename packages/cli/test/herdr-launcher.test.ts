// @module-tag slow
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const LAUNCHER = fileURLToPath(new URL("../../../modules/herdr/pifi-herdr.sh", import.meta.url));

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sy-launcher-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("sh", [LAUNCHER, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...env },
  });
}

function pair(name: string) {
  const dir = join(home, ".config", "pifi-herdr");
  mkdirSync(dir, { recursive: true });
  // A fake pifi that prints the client config, the herdr session and its arguments.
  const fake = join(home, "fake-pifi");
  writeFileSync(
    fake,
    '#!/bin/sh\nprintf "%s|" "$PIFI_CLIENT_CONFIG" "$PIFI_VIEW" "$PIFI_HERDR_SESSION" "$@"\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, `${name}.env`),
    `PIFI_CLI="sh ${fake}"\nPIFI_CLIENT_CONFIG="/cfg/dev.json"\nPIFI_VIEW="work"\n`,
  );
}

describe("pifi-herdr.sh", () => {
  it("runs pifi herdr with the paired session's settings", () => {
    pair("pifi-dev");
    const r = run(["status"], {
      HERDR_SOCKET_PATH: join(home, ".config/herdr/sessions/pifi-dev/herdr.sock"),
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("/cfg/dev.json|work|pifi-dev|herdr|status|");
  });

  it("maps new-here to new --here", () => {
    pair("pifi-dev");
    const r = run(["new-here"], { HERDR_SESSION: "pifi-dev" });
    expect(r.stdout).toBe("/cfg/dev.json|work|pifi-dev|herdr|new|--here|");
  });

  it("runs pifi tui for a view, and old pane commands as before", () => {
    pair("pifi-dev");
    const env = { HERDR_SESSION: "pifi-dev" };
    expect(run(["tui", "ses_1", "--auto"], env).stdout).toBe(
      "/cfg/dev.json|work|pifi-dev|tui|ses_1|--auto|",
    );
    expect(run(["pane", "ses_1"], env).stdout).toBe(
      "/cfg/dev.json|work|pifi-dev|herdr|pane|ses_1|",
    );
  });

  it("runs with defaults in sessions without an env file", () => {
    const fake = join(home, "pifi");
    writeFileSync(fake, '#!/bin/sh\nprintf "%s|" "$PIFI_HERDR_SESSION" "$@"\n', {
      mode: 0o755,
    });
    const r = run(["daemon", "--ensure"], {
      HERDR_SOCKET_PATH: join(home, ".config/herdr/herdr.sock"),
      PATH: `${home}:${process.env.PATH}`,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("default|herdr|daemon|--ensure|");
  });
});
