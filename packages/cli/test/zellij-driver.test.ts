import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotAttached } from "../src/clients/driver.js";
import type { CliStream } from "../src/clients/exec.js";
import { detectPane } from "../src/clients/registry.js";
import { createZellijModule, viewSessionOf, ZellijDriver } from "../src/clients/zellij.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-zellij-driver-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const HEADER = "CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n";
const ATTACHED = `${HEADER}1          terminal_3     zsh\n`;

/** A zellij that answers by the action name (`list-clients`, ...) and records calls. */
function fakeZellij(replies: Record<string, string> = {}) {
  const calls: { args: string[]; env?: Record<string, string | undefined> }[] = [];
  const run = async (args: string[], opts?: { env?: Record<string, string | undefined> }) => {
    calls.push({ args, ...(opts?.env ? { env: opts.env } : {}) });
    const action = args[args.indexOf("action") + 1] ?? "";
    if (action in replies) return replies[action]!;
    if (action === "new-tab") return "2\n";
    return "";
  };
  return { calls, run, args: () => calls.map((c) => c.args) };
}

const req = (over: Record<string, unknown> = {}) => ({
  argv: ["sh", "/state/pifi-zellij", "tui", "ses_1", "--auto"],
  title: "Title ses_1",
  cwd: dir,
  group: { key: "wsp_main", label: "pifi", checkoutPath: dir },
  auto: true,
  ...over,
});

describe("zellij driver", () => {
  it("detects the session and pane from the environment", async () => {
    const m = createZellijModule({ run: fakeZellij().run });
    expect(await m.detect({})).toBeNull();
    expect(await m.detect({ ZELLIJ: "0" })).toBeNull();
    expect(
      await m.detect({ ZELLIJ: "0", ZELLIJ_SESSION_NAME: "pifi", ZELLIJ_PANE_ID: "4" }),
    ).toEqual({ name: "pifi", paneId: "terminal_4" });
    expect(await m.sessionName({ ZELLIJ: "0", ZELLIJ_SESSION_NAME: "work" })).toBe("work");
    expect(await m.sessionName({ PIFI_ZELLIJ_SESSION: "given", ZELLIJ_SESSION_NAME: "w" })).toBe(
      "given",
    );
    // The registry finds it after herdr and before tmux.
    const here = await detectPane(
      { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "pifi", ZELLIJ_PANE_ID: "4", TMUX: "/t" },
      { machine: "mac", drivers: [m] },
    );
    expect(here).toMatchObject({ clientId: "zellij:pifi@mac", paneId: "terminal_4" });
  });

  it("refuses to open with no client attached", async () => {
    const z = fakeZellij({ "list-clients": HEADER });
    const d = new ZellijDriver("pifi", { run: z.run });
    expect(await d.focus()).toEqual({ attached: false, paneId: null, paneIds: [] });
    await expect(d.open(req())).rejects.toBeInstanceOf(NotAttached);
    expect(z.args().some((a) => a.includes("new-tab"))).toBe(false);
  });

  it("new-tab with --no-focus, name and cwd", async () => {
    const z = fakeZellij({ "list-clients": ATTACHED });
    const d = new ZellijDriver("pifi", { run: z.run });
    expect(await d.focus()).toEqual({
      attached: true,
      paneId: "terminal_3",
      paneIds: ["terminal_3"],
    });
    await d.open(req());
    expect(z.args().at(-1)).toEqual([
      "--session",
      "pifi",
      "action",
      "new-tab",
      "--name=Title ses_1",
      "--cwd",
      dir,
      "--no-focus",
      "--close-on-exit",
      "--",
      "sh",
      "/state/pifi-zellij",
      "tui",
      "ses_1",
      "--auto",
    ]);
    // A cwd that is not on this machine is left to Zellij.
    await d.open(req({ cwd: "/not/here", argv: ["pifi", "tui", "ses 2"] }));
    expect(z.args().at(-1)).toEqual([
      "--session",
      "pifi",
      "action",
      "new-tab",
      "--name=Title ses_1",
      "--no-focus",
      "--close-on-exit",
      "--",
      "pifi",
      "tui",
      "ses 2",
    ]);
    // A bare pane number is a terminal pane.
    const bare = fakeZellij({ "list-clients": `${HEADER}1 5 zsh\n` });
    expect(await new ZellijDriver("pifi", { run: bare.run }).focus()).toEqual({
      attached: true,
      paneId: "terminal_5",
      paneIds: ["terminal_5"],
    });
  });

  it("reports the focused pane of every attached client", async () => {
    const two = fakeZellij({ "list-clients": `${HEADER}1 terminal_3 zsh\n2 terminal_7 pifi\n` });
    expect(await new ZellijDriver("pifi", { run: two.run }).focus()).toEqual({
      attached: true,
      paneId: "terminal_3",
      paneIds: ["terminal_3", "terminal_7"],
    });
  });

  it("finds views restored but held after a restart", async () => {
    const panes = JSON.stringify([
      { id: 0, is_plugin: true, tab_id: 1, is_held: true, terminal_command: null },
      {
        id: 3,
        is_plugin: false,
        tab_id: 1,
        is_held: true,
        terminal_command: "sh /state/pifi-zellij tui --auto --client zellij:pifi@mac -- ses_1",
      },
      // An older view: the id right after tui.
      { id: 4, is_plugin: false, tab_id: 2, is_held: true, terminal_command: "pifi tui ses_2" },
      // Running, not held.
      { id: 5, is_plugin: false, tab_id: 3, is_held: false, terminal_command: "pifi tui ses_3" },
      // Not a view.
      { id: 6, is_plugin: false, tab_id: 4, is_held: true, terminal_command: "htop" },
    ]);
    const z = fakeZellij({ "list-panes": panes });
    expect(await new ZellijDriver("pifi", { run: z.run }).heldViews()).toEqual(["ses_1", "ses_2"]);
    expect(viewSessionOf("node main.js tui --workspace wsp_1 --no-resume ses_4")).toBe("ses_4");
    expect(viewSessionOf("pifi tui -- 'ses_5'")).toBe("ses_5");
    expect(viewSessionOf("pifi tui -- ../etc")).toBeNull();
    expect(viewSessionOf("pifi tui")).toBeNull();
  });

  it("renames only a tab with one pane", async () => {
    const panes = JSON.stringify([
      { id: 0, is_plugin: true, tab_id: 1 },
      { id: 3, is_plugin: false, tab_id: 1 },
      { id: 4, is_plugin: false, tab_id: 2 },
      { id: 5, is_plugin: false, tab_id: 2 },
      // A plugin pane with the same number is another pane.
      { id: 4, is_plugin: true, tab_id: 1 },
    ]);
    const z = fakeZellij({ "list-panes": panes });
    const d = new ZellijDriver("pifi", { run: z.run });
    await d.rename("terminal_3", "New");
    expect(z.args().at(-1)).toEqual([
      "--session",
      "pifi",
      "action",
      "rename-tab-by-id",
      "1",
      "New",
    ]);
    const before = z.calls.length;
    await d.rename("terminal_4", "Split");
    await d.rename("plugin_0", "Nope");
    expect(
      z
        .args()
        .slice(before)
        .map((a) => a[3]),
    ).toEqual(["list-panes"]);
  });

  it("set-resurrect-command on attach", async () => {
    const z = fakeZellij();
    const m = createZellijModule({ run: z.run });
    const env = { ZELLIJ: "0", ZELLIJ_SESSION_NAME: "pifi", ZELLIJ_PANE_ID: "7" };
    const info = {
      sessionId: "ses_1",
      title: "T",
      argv: ["sh", "/state/pifi-zellij", "tui", "ses_1", "--no-resume"],
      cwd: "/work",
    };
    await m.onAttach!(env, info);
    // The pane's own session, from its environment: no --session.
    expect(z.calls.at(-1)).toEqual({
      args: [
        "action",
        "set-resurrect-command",
        "--pane-id",
        "terminal_7",
        "--cwd",
        "/work",
        "--",
        "sh",
        "/state/pifi-zellij",
        "tui",
        "ses_1",
        "--no-resume",
      ],
      env,
    });
    await m.onLeave!(env);
    expect(z.calls.at(-1)!.args).toEqual([
      "action",
      "set-resurrect-command",
      "--pane-id",
      "terminal_7",
      "--clear",
    ]);
    // Outside Zellij: nothing.
    const n = z.calls.length;
    await m.onAttach!({}, info);
    expect(z.calls.length).toBe(n);
  });

  it("is alive while list-tabs answers, and watches focus and closed panes", async () => {
    const z = fakeZellij({ "list-tabs": "[]" });
    let streamed: string[] = [];
    let emit: (l: string) => void = () => {};
    let end: () => void = () => {};
    const stream: CliStream = (args, onLine, onEnd) => {
      streamed = args;
      emit = onLine;
      end = onEnd;
      return { close() {} };
    };
    const d = new ZellijDriver("pifi", { run: z.run, stream });
    expect(await d.alive()).toBe(true);
    expect(z.args().at(-1)).toEqual(["--session", "pifi", "action", "list-tabs", "--json"]);
    const dead = new ZellijDriver("gone", {
      run: async () => {
        throw new Error("Session 'gone' not found");
      },
    });
    expect(await dead.alive()).toBe(false);

    let changes = 0;
    let ended = false;
    d.watch(
      () => changes++,
      () => {
        ended = true;
      },
    );
    expect(streamed).toEqual([
      "--session",
      "pifi",
      "events",
      "--no-initial-state",
      "-t",
      "pane_focused",
      "-t",
      "tab_focused",
      "-t",
      "client_attached",
      "-t",
      "client_detached",
      "-t",
      "pane_closed",
    ]);
    emit('{"event":"pane_closed","pane_id":"terminal_8","tab_id":0}');
    expect(changes).toBe(1);
    end();
    expect(ended).toBe(true);
  });
});
