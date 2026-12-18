// @module-tag slow
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const LAUNCHER = fileURLToPath(new URL("../../../modules/tmux/pifi-tmux.sh", import.meta.url));

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sy-tmux-launcher-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("sh", [LAUNCHER, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...env },
  });
}

describe("pifi-tmux.sh", () => {
  it("exports the paired session's settings, including the view", () => {
    const dir = join(home, ".config", "pifi-tmux");
    mkdirSync(dir, { recursive: true });
    const fake = join(home, "fake-pifi");
    writeFileSync(
      fake,
      '#!/bin/sh\nprintf "%s|" "$PIFI_CLIENT_CONFIG" "$PIFI_VIEW" "$PIFI_TMUX_SESSION" "$@"\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, "work.env"),
      `PIFI_CLI="sh ${fake}"\nPIFI_CLIENT_CONFIG="/cfg/dev.json"\nPIFI_VIEW="work"\n`,
    );
    const r = run(["status"], { PIFI_TMUX_SESSION: "work" });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("/cfg/dev.json|work|work|tmux|status|");
    // `prefix S` runs the picker; a window the daemon opens runs a view.
    expect(run(["tui"], { PIFI_TMUX_SESSION: "work" }).stdout).toBe("/cfg/dev.json|work|work|tui|");
    expect(run(["tui", "ses_1", "--auto"], { PIFI_TMUX_SESSION: "work" }).stdout).toBe(
      "/cfg/dev.json|work|work|tui|ses_1|--auto|",
    );
  });

  it("runs with defaults in sessions without an env file", () => {
    const fake = join(home, "pifi");
    writeFileSync(fake, '#!/bin/sh\nprintf "%s|" "$PIFI_TMUX_SESSION" "$@"\n', {
      mode: 0o755,
    });
    const r = run(["daemon", "--ensure"], {
      PIFI_TMUX_SESSION: "none",
      PATH: `${home}:${process.env.PATH}`,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("none|tmux|daemon|--ensure|");
  });
});
