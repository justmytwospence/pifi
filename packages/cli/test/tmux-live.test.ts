// @module-tag slow
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CliRun, cliRun } from "../src/clients/exec.js";
import { viewTitle } from "../src/clients/plan.js";
import { TmuxDriver } from "../src/clients/tmux.js";
import { session } from "./herdr-fixtures.js";

/*
 * The tmux driver against a real tmux, on a private server (`tmux -L pifi-test-<pid>`): never the
 * user's own sessions.
 */

const SOCKET = `pifi-test-${process.pid}`;
const HAS_TMUX = spawnSync("tmux", ["-V"]).status === 0;
const tmux = cliRun("tmux", 5000);
const run: CliRun = (args, opts) => tmux(["-L", SOCKET, "-f", "/dev/null", ...args], opts);

const TITLES = ["-n danger", "fix #S and #{pane_id}", 'a "quoted" title', "x".repeat(200)];

interface Window {
  id: string;
  pane: string;
  name: string;
  automatic: string;
}

async function windows(): Promise<Window[]> {
  const out = await run([
    "list-windows",
    "-t",
    "=work:",
    "-F",
    "#{window_id}\t#{pane_id}\t#{automatic-rename}\t#{window_name}",
  ]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [id, pane, automatic, ...name] = l.split("\t");
      return { id: id!, pane: pane!, automatic: automatic!, name: name.join("\t") };
    });
}

const killServer = () => run(["kill-server"]).catch(() => "");

describe.skipIf(!HAS_TMUX)("tmux driver on a real tmux", () => {
  let socketPath = "";
  beforeAll(async () => {
    await killServer();
    await run(["new-session", "-d", "-s", "work", "-x", "200", "-y", "50"]);
    socketPath = (await run(["display-message", "-p", "#{socket_path}"])).trim();
  });
  afterAll(async () => {
    await killServer();
    // tmux leaves its socket file behind.
    if (socketPath.endsWith(`/${SOCKET}`)) rmSync(socketPath, { force: true });
  });

  it("opens and renames windows with hostile titles as text", async () => {
    const d = new TmuxDriver("work", run);
    expect(await d.alive()).toBe(true);
    const titles = TITLES.map((t, i) => viewTitle(session(`ses_${i}`, { title: t })));
    expect(titles[0]).toBe("n danger");
    const before = new Set((await windows()).map((w) => w.id));
    for (const title of titles) {
      await d.open({
        argv: ["sleep", "300"],
        title,
        cwd: null,
        group: { key: "k", label: "k", checkoutPath: null },
        auto: true,
      });
    }
    const opened = (await windows()).filter((w) => !before.has(w.id));
    expect(opened.map((w) => w.name)).toEqual(titles);
    expect(opened.every((w) => w.automatic === "0")).toBe(true);

    // Each window renamed to the next title.
    const next = titles.map((_, i) => titles[(i + 1) % titles.length]!);
    for (const [i, w] of opened.entries()) await d.rename(w.pane, next[i]!);
    const renamed = (await windows()).filter((w) => !before.has(w.id));
    expect(renamed.map((w) => w.name)).toEqual(next);
  });

  it("leaves a window tmux names by itself alone", async () => {
    const d = new TmuxDriver("work", run);
    const pane = (
      await run(["new-window", "-d", "-t", "=work:", "-P", "-F", "#{pane_id}", "sleep 300"])
    ).trim();
    const name = (await windows()).find((w) => w.pane === pane)!.name;
    await d.rename(pane, "PiFi title");
    const w = (await windows()).find((x) => x.pane === pane)!;
    expect(w.name).toBe(name);
    expect(w.automatic).toBe("1");
  });

  it("finds its session again after a restart reused its id, and is gone once tmux is", async () => {
    const d = new TmuxDriver("work", run);
    expect(await d.alive()).toBe(true);
    await killServer();
    // `$0` now names another session; `work` is `$1`.
    await run(["new-session", "-d", "-s", "other", "-x", "80", "-y", "20"]);
    await run(["new-session", "-d", "-s", "work", "-x", "80", "-y", "20"]);
    expect(await d.alive()).toBe(true);
    const before = new Set((await windows()).map((w) => w.id));
    await d.open({
      argv: ["sleep", "300"],
      title: "here",
      cwd: null,
      group: { key: "k", label: "k", checkoutPath: null },
    });
    expect((await windows()).filter((w) => !before.has(w.id)).map((w) => w.name)).toEqual(["here"]);
    await killServer();
    expect(await d.alive()).toBe(false);
  });
});
