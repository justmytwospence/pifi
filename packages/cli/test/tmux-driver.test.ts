import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTmuxModule, TmuxDriver } from "../src/clients/tmux.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-tmux-driver-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A tmux that answers from `replies` (by the first argument and the format) and records calls. */
function fakeTmux(replies: Record<string, string> = {}) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const key = Object.keys(replies).find((k) => args.join(" ").includes(k));
    if (key === undefined) {
      if (args[0] === "new-window") return "@7\n";
      return "";
    }
    return replies[key]!;
  };
  return { calls, run };
}

describe("tmux driver", () => {
  it("new-window -d with the title and cwd", async () => {
    const t = fakeTmux({ "#{session_id}": "$3\n" });
    const d = new TmuxDriver("work", t.run);
    await d.open({
      argv: ["sh", "/state/pifi-tmux", "tui", "ses_1", "--auto"],
      title: "Title ses_1",
      cwd: dir,
      group: { key: "wsp_main", label: "pifi", checkoutPath: dir },
      auto: true,
    });
    expect(t.calls.slice(1)).toEqual([
      [
        "new-window",
        "-d",
        "-t",
        "$3:",
        "-n",
        "Title ses_1",
        "-c",
        dir,
        "-P",
        "-F",
        "#{window_id}",
        "sh /state/pifi-tmux tui ses_1 --auto",
      ],
      ["set-option", "-w", "-t", "@7", "automatic-rename", "off"],
    ]);
    // Formats in a title stay text.
    await d.open({
      argv: ["pifi", "tui", "--", "ses_1"],
      title: "#(touch /tmp/x) #S",
      cwd: null,
      group: { key: "k", label: "k", checkoutPath: null },
    });
    expect(t.calls.at(-2)?.[5]).toBe("##(touch /tmp/x) ##S");
    // A command with control characters is refused: no quoting keeps them from tmux.
    await expect(
      d.open({
        argv: ["pifi", "tui", "--", "ses\n1"],
        title: "x",
        cwd: null,
        group: { key: "k", label: "k", checkoutPath: null },
      }),
    ).rejects.toThrow("Refusing a command with control characters");
    // A cwd that is not on this machine is left to tmux.
    await d.open({
      argv: ["pifi", "tui", "ses 2"],
      title: "Two",
      cwd: "/not/here",
      group: { key: "k", label: "k", checkoutPath: null },
    });
    expect(t.calls.at(-2)).toEqual([
      "new-window",
      "-d",
      "-t",
      "$3:",
      "-n",
      "Two",
      "-P",
      "-F",
      "#{window_id}",
      "pifi tui 'ses 2'",
    ]);
  });

  it("targets the session by id", async () => {
    const t = fakeTmux({
      "#{session_id}": "$3\n",
      "#{session_name}": "work\n",
      "#{session_attached}": "1\t%5\n",
    });
    const d = new TmuxDriver("work", t.run);
    expect(await d.focus()).toEqual({ attached: true, paneId: "%5" });
    expect(t.calls).toEqual([
      ["display-message", "-p", "-t", "=work:", "#{session_id}"],
      ["display-message", "-p", "-t", "$3", "#{session_attached}\t#{pane_id}"],
    ]);
    // The id is checked against the name before it is used again.
    await d.focus();
    expect(t.calls.slice(2)).toEqual([
      ["display-message", "-p", "-t", "$3", "#{session_name}"],
      ["display-message", "-p", "-t", "$3", "#{session_attached}\t#{pane_id}"],
    ]);
    await d.notify("hello");
    expect(t.calls.at(-1)).toEqual(["display-message", "-t", "$3", "PiFi: hello"]);

    const detached = new TmuxDriver("gone", fakeTmux({ "#{session_attached}": "0\t%1\n" }).run);
    expect((await detached.focus()).attached).toBe(false);
  });

  it("re-resolves a reused session id", async () => {
    // tmux restarted: `$3` now names another session, and `work` is `$5`.
    let names: Record<string, string> = { $3: "work" };
    let ids: Record<string, string> = { work: "$3" };
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      const target = args[args.indexOf("-t") + 1] ?? "";
      const fmt = args.at(-1);
      if (fmt === "#{session_name}") {
        if (!(target in names)) throw new Error(`can't find session: ${target}`);
        return `${names[target]}\n`;
      }
      if (fmt === "#{session_id}") return `${ids[target.replace(/^=|:$/g, "")] ?? ""}\n`;
      return "";
    };
    const d = new TmuxDriver("work", run);
    expect(await d.alive()).toBe(true);
    expect(calls.at(-1)).toEqual(["has-session", "-t", "$3"]);
    names = { $3: "other", $5: "work" };
    ids = { work: "$5", other: "$3" };
    expect(await d.alive()).toBe(true);
    expect(calls.at(-1)).toEqual(["has-session", "-t", "$5"]);
    // Gone altogether: the name, so has-session fails rather than finding another session.
    names = {};
    ids = {};
    await d.alive();
    expect(calls.at(-1)).toEqual(["has-session", "-t", "=work"]);
  });

  it("is alive while has-session finds its session", async () => {
    const t = fakeTmux({ "#{session_id}": "$3\n" });
    expect(await new TmuxDriver("work", t.run).alive()).toBe(true);
    expect(t.calls.at(-1)).toEqual(["has-session", "-t", "$3"]);
    const dead = new TmuxDriver("work", async () => {
      throw new Error("no server running");
    });
    expect(await dead.alive()).toBe(false);
  });

  it("renames only a window the view has to itself", async () => {
    const one = fakeTmux({ "#{window_panes}": "1\t0\told\n" });
    await new TmuxDriver("work", one.run).rename("%5", "New");
    expect(one.calls.at(-1)).toEqual(["rename-window", "-t", "%5", "New"]);
    // tmux expands formats in names: a `#` is doubled.
    await new TmuxDriver("work", one.run).rename("%5", "fix #S and #{pane_id}");
    expect(one.calls.at(-1)).toEqual(["rename-window", "-t", "%5", "fix ##S and ##{pane_id}"]);
    const split = fakeTmux({ "#{window_panes}": "2\t0\told\n" });
    await new TmuxDriver("work", split.run).rename("%5", "New");
    expect(split.calls.map((c) => c[0])).toEqual(["display-message"]);
    // A window tmux names by itself is not one PiFi opened: renaming would turn that off.
    const automatic = fakeTmux({ "#{window_panes}": "1\t1\tzsh\n" });
    await new TmuxDriver("work", automatic.run).rename("%5", "New");
    expect(automatic.calls.map((c) => c[0])).toEqual(["display-message"]);
  });

  it("detects the session and pane from the environment", async () => {
    const t = fakeTmux({ "#S": "work\n" });
    const m = createTmuxModule(t.run);
    expect(await m.detect({})).toBeNull();
    expect(await m.detect({ TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%4" })).toEqual({
      name: "work",
      paneId: "%4",
    });
    expect(t.calls.at(-1)).toEqual(["display-message", "-p", "-t", "%4", "#S"]);
  });
});
