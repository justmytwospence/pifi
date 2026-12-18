// @module-tag slow
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = (kind: string) =>
  fileURLToPath(new URL(`../../../modules/${kind}/pifi-${kind}.sh`, import.meta.url));

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pifi-launchers-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(kind: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync("sh", [script(kind), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, ...env },
  });
}

/** A fake pifi printing the client config, the session variable and its arguments. */
function fakePifi(variable: string): string {
  const fake = join(home, "fake-pifi");
  writeFileSync(fake, `#!/bin/sh\nprintf "%s|" "$PIFI_CLIENT_CONFIG" "$${variable}" "$@"\n`, {
    mode: 0o755,
  });
  return fake;
}

describe("pifi-zellij.sh", () => {
  it("names the session from Zellij and runs the generic client commands", () => {
    const fake = fakePifi("PIFI_ZELLIJ_SESSION");
    const dir = join(home, ".config", "pifi-zellij");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "work.env"), `PIFI_CLI="sh ${fake}"\nPIFI_CLIENT_CONFIG="/cfg.json"\n`);
    const env = { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "work" };
    const r = run("zellij", ["daemon", "--ensure"], env);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("/cfg.json|work|client|daemon|--ensure|--kind|zellij|");
    expect(run("zellij", ["tui"], env).stdout).toBe("/cfg.json|work|tui|");
    expect(run("zellij", ["tui", "ses_1", "--auto"], env).stdout).toBe(
      "/cfg.json|work|tui|ses_1|--auto|",
    );
  });
});

describe("daemon --ensure", () => {
  it("returns without running pifi while the daemon's lock names a live process", () => {
    for (const [kind, env] of [
      ["zellij", { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "work" }],
      ["rex", { PIFI_REX_SESSION: "work" }],
    ] as const) {
      const fake = fakePifi("XDG_STATE_HOME");
      const state = join(home, "state");
      const dir = join(state, `pifi-${kind}`, "work");
      mkdirSync(dir, { recursive: true });
      const withState = { ...env, XDG_STATE_HOME: state, PIFI_CLI: fake };
      writeFileSync(join(dir, "daemon.lock"), String(process.pid));
      const up = run(kind, ["daemon", "--ensure"], withState);
      expect(up.status, kind).toBe(0);
      expect(up.stdout, kind).toBe("");
      // A stale lock: pifi decides.
      writeFileSync(join(dir, "daemon.lock"), "999999");
      expect(run(kind, ["daemon", "--ensure"], withState).stdout, kind).toBe(
        `|${state}|client|daemon|--ensure|--kind|${kind}|`,
      );
      // Other commands always run pifi.
      writeFileSync(join(dir, "daemon.lock"), String(process.pid));
      expect(run(kind, ["status"], withState).stdout, kind).toBe(
        `|${state}|client|status|--kind|${kind}|`,
      );
    }
  });
});

describe("pifi-rex.sh", () => {
  it("names the session by its label, never starting a server", () => {
    const fake = fakePifi("PIFI_REX_SESSION");
    const bin = join(home, "bin");
    mkdirSync(bin);
    // Only the top-level label counts, not a window's.
    writeFileSync(
      join(bin, "rex"),
      `#!/bin/sh
[ "$1" = "--autostart=false" ] || exit 9
cat <<'JSON'
{
  "session_id": "session:1",
  "label": "My Work@home",
  "windows": [
    {
      "label": "Window 1"
    }
  ]
}
JSON
`,
      { mode: 0o755 },
    );
    const env = { REX_SESSION: "session:1", PATH: `${bin}:${process.env.PATH}`, PIFI_CLI: fake };
    const r = run("rex", ["status"], env);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("|My-Work-home|client|status|--kind|rex|");
    // Without Rex: the default session.
    const none = run("rex", ["tui"], { PIFI_CLI: fake });
    expect(none.stdout).toBe("|pifi|tui|");
  });
});
