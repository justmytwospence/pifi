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
