import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clientId, enrollRuntimeDir, isEnrollMeta, paneId } from "../src/bridge/enroll.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function stateDir(withRuntime = true): string {
  const d = mkdtempSync(join(tmpdir(), "sy-enroll-"));
  dirs.push(d);
  if (withRuntime) mkdirSync(join(d, "runtime"));
  return d;
}

describe("clientId", () => {
  it("names the herdr session from its socket, then HERDR_SESSION, then default", () => {
    expect(clientId({ HERDR_ENV: "1", HERDR_SOCKET_PATH: "/h/herdr.sock" }, "mac")).toBe(
      "herdr:default@mac",
    );
    expect(
      clientId({ HERDR_ENV: "1", HERDR_SOCKET_PATH: "/h/sessions/vo/herdr.sock" }, "mac"),
    ).toBe("herdr:vo@mac");
    expect(clientId({ HERDR_ENV: "1", HERDR_SESSION: "fg" }, "mac")).toBe("herdr:fg@mac");
    expect(clientId({}, "mac", () => null)).toBeNull();
  });

  it("prefers generic PIFI_CLIENT_ID and PIFI_PANE_ID without probing tmux or herdr", () => {
    let probed = false;
    const tmuxProbe = () => {
      probed = true;
      return "work";
    };
    expect(
      clientId(
        {
          PIFI_CLIENT_ID: "zellij:main@box",
          HERDR_ENV: "1",
          TMUX: "/tmp/tmux",
        },
        "mac",
        tmuxProbe,
      ),
    ).toBe("zellij:main@box");
    expect(clientId({ PIFI_CLIENT_ID: "zellij:main" }, "mac", tmuxProbe)).toBe("zellij:main@mac");
    expect(probed).toBe(false);
    // Invalid explicit ID falls back cleanly.
    expect(clientId({ PIFI_CLIENT_ID: "BAD ID", HERDR_ENV: "1", HERDR_SESSION: "vo" }, "mac")).toBe(
      "herdr:vo@mac",
    );
    expect(paneId({ PIFI_PANE_ID: "pane-7", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2" })).toBe(
      "pane-7",
    );
  });
});

describe("tmux", () => {
  it("names the tmux session, and herdr wins inside tmux", () => {
    const tmux = { TMUX: "/tmp/tmux-501/default,1,0", TMUX_PANE: "%3" };
    const name = (env: Record<string, string | undefined>) => (env.TMUX ? "work" : null);
    expect(clientId(tmux, "mac", name)).toBe("tmux:work@mac");
    expect(clientId({ ...tmux, HERDR_ENV: "1", HERDR_SESSION: "vo" }, "mac", name)).toBe(
      "herdr:vo@mac",
    );
    expect(clientId(tmux, "mac", () => null)).toBeNull();
  });

  it("records the pane in its terminal's ids", () => {
    expect(paneId({ HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", TMUX_PANE: "%3" })).toBe("w1:p2");
    expect(paneId({ TMUX: "/t", TMUX_PANE: "%3" })).toBe("%3");
    expect(paneId({ TMUX_PANE: "%3" })).toBeNull();
  });
});

describe("zellij", () => {
  const zj = { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "pifi", ZELLIJ_PANE_ID: "4" };
  it("names the Zellij session, after herdr and before tmux", () => {
    let probed = false;
    const tmuxProbe = () => {
      probed = true;
      return "work";
    };
    expect(clientId(zj, "mac", tmuxProbe)).toBe("zellij:pifi@mac");
    expect(probed).toBe(false);
    expect(clientId({ ...zj, HERDR_ENV: "1", HERDR_SESSION: "vo" }, "mac")).toBe("herdr:vo@mac");
    // ZELLIJ alone (no session name) is not a client.
    expect(clientId({ ZELLIJ: "0" }, "mac", () => null)).toBeNull();
    expect(clientId({ ZELLIJ_SESSION_NAME: "pifi" }, "mac", () => null)).toBeNull();
  });

  it("records the pane as terminal_<n>", () => {
    expect(paneId(zj)).toBe("terminal_4");
    expect(paneId({ ...zj, PIFI_PANE_ID: "p" })).toBe("p");
    expect(paneId({ ...zj, ZELLIJ_PANE_ID: undefined })).toBeNull();
  });

  it("has no Rex probe: its name needs a rex call", () => {
    expect(
      clientId({ REX_SESSION: "session:1", REX_BLOCK: "block:2" }, "mac", () => null),
    ).toBeNull();
  });
});

describe("enrollRuntimeDir", () => {
  it("uses the host agent's runtime directory when it exists", () => {
    const d = stateDir();
    expect(enrollRuntimeDir({ PIFI_STATE_DIR: d }, true)).toBe(join(d, "runtime"));
    const other = stateDir();
    expect(enrollRuntimeDir({ PIFI_STATE_DIR: d, PIFI_ENROLL_STATE_DIR: other }, true)).toBe(
      join(other, "runtime"),
    );
  });

  it("does not enrol Pi that PiFi started, opted out, without a terminal or agent", () => {
    const d = stateDir();
    const env = { PIFI_STATE_DIR: d };
    expect(enrollRuntimeDir({ ...env, PIFI_CONTROL_SOCKET: "/x" }, true)).toBeNull();
    expect(enrollRuntimeDir({ ...env, PIFI_BRIDGE_SOCKET: "/x" }, true)).toBeNull();
    expect(enrollRuntimeDir({ ...env, PIFI_ENROLL: "0" }, true)).toBeNull();
    expect(enrollRuntimeDir(env, false)).toBeNull();
    expect(enrollRuntimeDir({ PIFI_STATE_DIR: stateDir(false) }, true)).toBeNull();
  });
});

describe("isEnrollMeta", () => {
  it("accepts complete meta only", () => {
    const meta = {
      pid: 12,
      cwd: "/repo",
      client: null,
      sessionId: "s",
      sessionFile: "/s.jsonl",
      startedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(isEnrollMeta(meta)).toBe(true);
    expect(isEnrollMeta({ ...meta, cwd: "repo" })).toBe(false);
    expect(isEnrollMeta({ ...meta, pid: 0 })).toBe(false);
    expect(isEnrollMeta({ ...meta, pane: "w1:p2" })).toBe(true);
    expect(isEnrollMeta({ ...meta, pane: 3 })).toBe(false);
    expect(isEnrollMeta(null)).toBe(false);
  });
});
