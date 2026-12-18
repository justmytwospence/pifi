import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenRequest } from "../src/clients/driver.js";
import { createHerdrModule, HerdrDriver } from "../src/clients/herdr.js";
import { FakeHerdr } from "./fake-herdr.js";

let dir: string;
let repo: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-herdr-driver-"));
  repo = join(dir, "repo");
  mkdirSync(join(repo, ".worktrees", "feat"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(ps: string[] = ["herdr"]) {
  const herdr = new FakeHerdr();
  const driver = new HerdrDriver(
    "default",
    {},
    { call: herdr.call, ps: async () => ps, stateDir: join(dir, "state"), real: (p) => p },
  );
  return { herdr, driver };
}

function req(
  over: Partial<OpenRequest> = {},
  group: Partial<OpenRequest["group"]> = {},
): OpenRequest {
  return {
    argv: ["sh", "/state/pifi-herdr", "tui", "ses_1", "--auto"],
    title: "Title ses_1",
    cwd: repo,
    group: { key: "wsp_main", label: "pifi", checkoutPath: repo, project: "prj_sy", ...group },
    auto: true,
    ...over,
  };
}

const typed = (h: FakeHerdr) => h.of("pane.send_text").map((p) => p.text);

describe("herdr driver", () => {
  it("opens a tab in the checkout's space without focus", async () => {
    const { herdr, driver } = setup();
    await driver.open(req());
    expect(herdr.of("workspace.create")).toEqual([{ cwd: repo, label: "pifi", focus: false }]);
    expect(herdr.of("tab.rename")).toEqual([{ tab_id: "w1:t2", label: "Title ses_1" }]);
    expect(typed(herdr)).toEqual(["exec sh /state/pifi-herdr tui ses_1 --auto"]);
    // The next session of that checkout gets a tab in the same space.
    await driver.open(req({ argv: ["sh", "/l", "tui", "ses_2", "--auto"], title: "Two" }));
    expect(herdr.of("workspace.create")).toHaveLength(1);
    expect(herdr.of("tab.create")).toEqual([
      { workspace_id: "w1", label: "Two", cwd: repo, focus: false },
    ]);
    expect(JSON.parse(readFileSync(join(dir, "state", "spaces.json"), "utf8")).spaces).toEqual({
      w1: { key: "wsp_main", label: "pifi", project: "prj_sy" },
    });
    // Once you close the space, the next one opens a new space.
    herdr.workspaces = [];
    await driver.open(req());
    expect(herdr.of("workspace.create")).toHaveLength(2);
  });

  it("keeps a project's spaces together", async () => {
    const { herdr, driver } = setup();
    herdr.workspaces.push({ workspace_id: "u1", label: "mine", number: 1 });
    await driver.open(req());
    herdr.workspaces.push({ workspace_id: "u2", label: "other", number: 3 });
    await driver.open(req({}, { key: "wsp_two", label: "pifi · two", checkoutPath: null }));
    expect(herdr.of("workspace.move")).toEqual([{ workspace_id: "w3", insert_index: 2 }]);
  });

  it("reuses the user's own space", async () => {
    const { herdr, driver } = setup();
    herdr.workspaces.push({
      workspace_id: "u1",
      label: "repo",
      number: 1,
      worktree: { checkout_path: repo, is_linked_worktree: false },
    });
    // Open in…: a tab in your space at that checkout.
    await driver.open(req({ auto: false, argv: ["sh", "/l", "tui", "ses_1"] }));
    expect(herdr.of("workspace.create")).toEqual([]);
    expect(herdr.of("tab.create")).toEqual([
      { workspace_id: "u1", label: "Title ses_1", cwd: repo, focus: false },
    ]);
    // What the client mirrors gets a space of its own: yours stays yours.
    await driver.open(req());
    expect(herdr.of("workspace.create")).toEqual([{ cwd: repo, label: "pifi", focus: false }]);
  });

  it("joins a worktree space to its group", async () => {
    const { herdr, driver } = setup();
    const wt = join(repo, ".worktrees", "feat");
    herdr.workspaces.push({
      workspace_id: "u7",
      label: "repo",
      number: 7,
      worktree: { checkout_path: repo, is_linked_worktree: false },
    });
    await driver.open(
      req({ cwd: wt }, { key: "wsp_wt", label: "feat", checkoutPath: wt, repoPath: repo }),
    );
    expect(herdr.of("workspace.create")).toEqual([{ cwd: wt, label: "feat", focus: false }]);
    expect(herdr.of("worktree.open")).toEqual([{ workspace_id: "u7", path: wt, focus: false }]);
    expect(herdr.of("workspace.move")).toEqual([]);
  });

  it("never groups under a space it opened, nor when no repository space is open", async () => {
    const wt = join(repo, ".worktrees", "feat");
    const worktree = () =>
      req({ cwd: wt }, { key: "wsp_wt", label: "feat", checkoutPath: wt, repoPath: repo });
    const none = setup();
    await none.driver.open(worktree());
    expect(none.herdr.of("worktree.open")).toEqual([]);

    const own = setup();
    own.herdr.git[repo] = false;
    await own.driver.open(req());
    await own.driver.open(worktree());
    expect(own.herdr.of("worktree.open")).toEqual([]);

    // Another pane already at the worktree: herdr would take that one.
    const busy = setup();
    busy.herdr.workspaces.push({
      workspace_id: "u7",
      label: "repo",
      number: 7,
      worktree: { checkout_path: repo, is_linked_worktree: false },
    });
    busy.herdr.addTab("u7", "x", wt);
    await busy.driver.open(worktree());
    expect(busy.herdr.of("worktree.open")).toEqual([]);
  });

  it("focus is null when no herdr client is attached", async () => {
    const attached = setup(["/opt/homebrew/bin/herdr"]);
    attached.herdr.focusedPane = "w1:p2";
    expect(await attached.driver.focus()).toEqual({ attached: true, paneId: "w1:p2" });
    const away = setup(["herdr server", "herdr --session other"]);
    expect((await away.driver.focus()).attached).toBe(false);
  });

  it("is alive while its socket answers", async () => {
    const { herdr, driver } = setup();
    expect(await driver.alive()).toBe(true);
    const gone = new HerdrDriver(
      "default",
      {},
      {
        call: async () => {
          throw new Error("ECONNREFUSED");
        },
      },
    );
    expect(await gone.alive()).toBe(false);
    expect(herdr.of("session.snapshot")).toHaveLength(1);
  });

  it("renames only a tab the view has to itself", async () => {
    const { herdr, driver } = setup();
    const a = herdr.addTab("w9", "old");
    await driver.rename(a.pane, "New");
    expect(herdr.of("tab.rename")).toEqual([{ tab_id: a.tab, label: "New" }]);
    await driver.rename(a.pane, "New");
    expect(herdr.of("tab.rename")).toHaveLength(1);
    herdr.panes.push({ pane_id: "w9:split", tab_id: a.tab, workspace_id: "w9" });
    await driver.rename(a.pane, "Newer");
    expect(herdr.of("tab.rename")).toHaveLength(1);
  });
});

describe("herdr pane hooks", () => {
  it("report the session and its resume command, then release the pane", async () => {
    const herdr = new FakeHerdr();
    const m = createHerdrModule({ call: () => herdr.call });
    const env = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SESSION: "work" };
    expect(await m.detect(env)).toEqual({ name: "work", paneId: "w1:p1" });
    expect(await m.detect({})).toBeNull();
    const info = {
      sessionId: "ses_1",
      title: "T",
      argv: ["sh", "/state/pifi-herdr", "tui", "ses_1", "--auto"],
      cwd: "/repo",
      host: "mac",
    };
    await m.onAttach!(env, info);
    await m.onStatus!(env, info, { state: "working", msg: "Thinking" });
    await m.onStatus!(env, info, { state: "working", msg: "Thinking" });
    await m.onStatus!(env, info, { state: "blocked", msg: "A question" });
    await m.onLeave!(env);
    expect(herdr.of("pane.report_agent").map((r) => [r.state, r.message, r.resume_argv])).toEqual([
      ["idle", null, info.argv],
      ["working", "Thinking", info.argv],
      ["blocked", "A question", info.argv],
    ]);
    expect(herdr.of("pane.report_metadata")[0]).toMatchObject({
      pane_id: "w1:p1",
      display_agent: "pi · mac",
      tokens: { pifi_session: "ses_1" },
    });
    expect(herdr.of("pane.release_agent")).toHaveLength(1);
  });
});
