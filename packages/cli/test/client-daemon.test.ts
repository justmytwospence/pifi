import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientDaemon, type ClientDaemonDeps, MAX_OPENS_PER_PASS } from "../src/clients/daemon.js";
import { type ClientDriver, NotAttached, type OpenRequest } from "../src/clients/driver.js";
import type { View } from "../src/clients/views.js";
import type { Bound } from "../src/mirror/binding.js";
import type { MirrorState } from "../src/mirror/state.js";
import { session } from "./herdr-fixtures.js";

const CID = "herdr:default@mac";

/** A multiplexer that records what it was asked and registers a view per open on request. */
class FakeDriver implements ClientDriver {
  readonly layout = "A tab per session";
  opened: OpenRequest[] = [];
  renamed: { paneId: string; title: string }[] = [];
  attached = true;
  focused: string | null = null;
  failWith: Error | null = null;
  async focus() {
    return { attached: this.attached, paneId: this.focused };
  }
  async open(req: OpenRequest) {
    if (this.failWith) throw this.failWith;
    this.opened.push(req);
  }
  async rename(paneId: string, title: string) {
    this.renamed.push({ paneId, title });
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-client-daemon-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(sessions: Session[], extra: Partial<ClientDaemonDeps> = {}) {
  const driver = new FakeDriver();
  const st: MirrorState = {
    sessions,
    workspaces: [
      {
        id: "wsp_main",
        checkoutId: "chk",
        projectId: "prj_sy",
        hostId: "hst_mac",
        path: "/repo",
        branch: "main",
        baseBranch: null,
        provenance: "main",
        git: {} as any,
        setup: { state: "none", log: "" },
        archivedAt: null,
        updatedAt: "2026-11-02T00:00:00Z",
      },
    ],
    projects: [{ id: "prj_sy", name: "pifi" }] as any,
    hosts: [{ id: "hst_mac", name: "mac", capabilities: { terminal: true } }] as any,
    checkouts: [{ id: "chk", projectId: "prj_sy", hostId: "hst_mac", path: "/repo" }] as any,
    scopes: [],
  };
  const views: View[] = [];
  const killed: number[] = [];
  const logs: string[] = [];
  const bound: { value: Bound } = { value: null };
  let pid = 100;
  const addView = (sessionId: string, over: Partial<View> = {}) => {
    const v: View = {
      pid: ++pid,
      sessionId,
      clientId: CID,
      paneId: `p${pid}`,
      auto: true,
      startedAt: 0,
      args: null,
      ...over,
    };
    views.push(v);
    return v;
  };
  const daemon = new ClientDaemon({
    driver,
    module: { kind: "herdr", noun: "tab" },
    clientId: CID,
    state: () => st,
    onStateChange: () => () => {},
    binding: () => bound.value,
    stateDir: dir,
    launcher: ["sh", "/state/pifi-herdr"],
    log: (l) => logs.push(l),
    hostId: "hst_mac",
    views: () => views,
    verify: () => true,
    kill: (p) => {
      killed.push(p);
      const i = views.findIndex((v) => v.pid === p);
      if (i >= 0) views.splice(i, 1);
    },
    debounceMs: 0,
    intervalMs: 0,
    confirmMs: 200,
    pollMs: 10,
    ...extra,
  });
  return { driver, st, views, addView, killed, logs, bound, daemon };
}

describe("ClientDaemon", () => {
  it("opens, renames and reports shows", async () => {
    let shows: string[] = [];
    const x = setup([session("ses_1")], { onShows: (ids) => (shows = ids) });
    await x.daemon.reconcile();
    expect(x.driver.opened).toEqual([
      {
        argv: ["sh", "/state/pifi-herdr", "tui", "--auto", "--client", CID, "--", "ses_1"],
        title: "Title ses_1",
        cwd: "/repo",
        group: {
          key: "wsp_main",
          label: "pifi",
          checkoutPath: "/repo",
          repoPath: null,
          project: "prj_sy",
        },
        auto: true,
      },
    ]);
    // Pending: not opened again before its view registers.
    await x.daemon.reconcile();
    expect(x.driver.opened).toHaveLength(1);
    x.addView("ses_1");
    await x.daemon.reconcile();
    expect(shows).toEqual(["ses_1"]);
    expect(x.driver.renamed).toEqual([{ paneId: "p101", title: "Title ses_1" }]);
    // The same title is not set again; a new one is.
    await x.daemon.reconcile();
    expect(x.driver.renamed).toHaveLength(1);
    x.st.sessions[0] = { ...x.st.sessions[0]!, title: "Renamed" };
    await x.daemon.reconcile();
    expect(x.driver.renamed.at(-1)).toEqual({ paneId: "p101", title: "Renamed" });
  });

  it("NotAttached leaves the session for the next pass", async () => {
    const x = setup([session("ses_1"), session("ses_2", { workspaceId: null, cwd: "/elsewhere" })]);
    x.driver.failWith = new NotAttached();
    await x.daemon.reconcile();
    expect(x.driver.opened).toEqual([]);
    x.driver.failWith = null;
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_1", "ses_2"]);
  });

  it("closes only views it opened, and a view you closed stays closed until it is unread", async () => {
    const x = setup([session("ses_1"), session("ses_2")]);
    const mine = x.addView("ses_1", { auto: false });
    const auto = x.addView("ses_2");
    // ses_2 is an extra on ses_1's branch: not wanted, so its automatic view goes.
    await x.daemon.reconcile();
    expect(x.killed).toEqual([auto.pid]);
    expect(x.views).toEqual([mine]);
    // You close ses_1's view: it is not reopened, and that is kept across restarts.
    x.views.splice(0);
    await x.daemon.reconcile();
    expect(x.driver.opened).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).dismissed).toEqual({
      ses_1: { at: "2026-11-02T00:00:00Z" },
    });
    const restarted = setup(x.st.sessions);
    await restarted.daemon.reconcile();
    expect(restarted.driver.opened).toEqual([]);
    // Activity alone does not bring it back; becoming unread does.
    x.st.sessions[0] = { ...x.st.sessions[0]!, lastActivityAt: "2026-11-02T01:00:00Z" };
    await x.daemon.reconcile();
    expect(x.driver.opened).toEqual([]);
    x.st.sessions[0] = { ...x.st.sessions[0]!, unreadSince: "2026-11-02T01:00:00Z" };
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_1"]);
  });

  it("stops opening a session whose opens never register a view, until it changes", async () => {
    let now = Date.parse("2026-11-03T00:00:00Z");
    const x = setup([session("ses_1")], { now: () => now });
    const pass = async () => {
      await x.daemon.reconcile();
      now += 60_000; // past pending
    };
    await pass();
    await pass();
    await pass();
    await pass();
    expect(x.driver.opened).toHaveLength(2);
    const line =
      "ses_1 did not register a view after 2 opens; not opening it again until it is unread again";
    expect(x.logs.filter((l) => l === line)).toHaveLength(1);
    // Activity alone does not reset it; becoming unread does.
    x.st.sessions[0] = { ...x.st.sessions[0]!, lastActivityAt: "2026-11-02T01:00:00Z" };
    await pass();
    expect(x.driver.opened).toHaveLength(2);
    x.st.sessions[0] = { ...x.st.sessions[0]!, unreadSince: "2026-11-02T01:00:00Z" };
    await pass();
    expect(x.driver.opened).toHaveLength(3);
    // A view that registers resets the count.
    x.addView("ses_1");
    await pass();
    // It goes while the multiplexer does not answer (not dismissed): nothing opens into it.
    x.views.splice(0);
    const focus = x.driver.focus.bind(x.driver);
    x.driver.focus = async () => {
      throw new Error("gone");
    };
    await pass();
    expect(x.driver.opened).toHaveLength(3);
    // Back: opened twice more, then not.
    x.driver.focus = focus;
    await pass();
    await pass();
    await pass();
    expect(x.driver.opened).toHaveLength(5);
  });

  it("a view gone while the multiplexer does not answer is not dismissed", async () => {
    const x = setup([session("ses_1")]);
    let alive = false;
    x.driver.alive = async () => alive;
    x.addView("ses_1", { auto: false });
    await x.daemon.reconcile();
    x.views.splice(0);
    await x.daemon.reconcile();
    expect(x.logs.some((l) => l.includes("was closed here"))).toBe(false);
    // Nothing opens until it answers; then the view comes back.
    expect(x.driver.opened).toEqual([]);
    alive = true;
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_1"]);
    // Answering, a view you close dismisses its session.
    x.addView("ses_1", { auto: false });
    await x.daemon.reconcile();
    x.views.splice(0);
    await x.daemon.reconcile();
    expect(x.logs).toContain("ses_1 was closed here: not reopened until it is unread again");
  });

  it("closes nothing when the focused pane is unknown or the pid runs something else", async () => {
    const verified: number[] = [];
    let matches = true;
    const x = setup([session("ses_1"), session("ses_2")], {
      verify: (v) => {
        verified.push(v.pid);
        return matches;
      },
    });
    x.addView("ses_1", { auto: false });
    const extra = x.addView("ses_2");
    x.driver.focus = async () => {
      throw new Error("no server");
    };
    await x.daemon.reconcile();
    expect(x.killed).toEqual([]);
    x.driver.focus = async () => ({ attached: true, paneId: null });
    matches = false;
    await x.daemon.reconcile();
    expect(verified).toEqual([extra.pid]);
    expect(x.killed).toEqual([]);
    matches = true;
    await x.daemon.reconcile();
    expect(x.killed).toEqual([extra.pid]);
  });

  it("checks focus again when the views change, and exits once it loses its lock", async () => {
    let checks = 0;
    let owns = true;
    let lost = 0;
    const x = setup([session("ses_1")], {
      onFocus: () => checks++,
      owns: () => owns,
      onLost: () => lost++,
    });
    await x.daemon.reconcile();
    expect(checks).toBe(0);
    x.addView("ses_1");
    await x.daemon.reconcile();
    expect(checks).toBe(1);
    await x.daemon.reconcile();
    expect(checks).toBe(1);
    // A view the daemon closed going counts too.
    x.bound.value = "off";
    await x.daemon.reconcile();
    expect(x.killed).toHaveLength(1);
    await x.daemon.reconcile();
    expect(checks).toBe(2);
    owns = false;
    expect(await x.daemon.reconcile()).toEqual([]);
    expect(lost).toBe(1);
    expect(x.logs).toContain("another daemon holds the lock now; exiting");
  });

  it("exits when its session is gone", async () => {
    let now = Date.parse("2026-11-03T00:00:00Z");
    let gone = 0;
    const x = setup([session("ses_1")], {
      now: () => now,
      name: "default",
      onGone: () => gone++,
    });
    let alive = false;
    x.driver.alive = async () => alive;
    const pass = async (ms: number) => {
      await x.daemon.reconcile();
      now += ms;
    };
    // Four passes in a row, but within a minute: not yet.
    for (let i = 0; i < 4; i++) await pass(10_000);
    expect(gone).toBe(0);
    expect(x.driver.opened).toEqual([]);
    // It answers again: the count starts over.
    alive = true;
    await pass(10_000);
    alive = false;
    for (let i = 0; i < 3; i++) await pass(30_000);
    expect(gone).toBe(0);
    await pass(0);
    expect(gone).toBe(1);
    expect(x.logs).toContain("herdr session default is gone; stopping");
    // Stopped: later passes do nothing.
    await x.daemon.reconcile();
    expect(gone).toBe(1);
  });

  it("watches the driver again with a growing delay", async () => {
    vi.useFakeTimers();
    try {
      const x = setup([]);
      const ends: (() => void)[] = [];
      const changes: (() => void)[] = [];
      x.driver.watch = (onChange, onEnd) => {
        changes.push(onChange);
        ends.push(onEnd);
        return { close() {} };
      };
      x.daemon.start();
      expect(ends).toHaveLength(1);
      const retry = async (ms: number) => {
        ends.at(-1)!();
        await vi.advanceTimersByTimeAsync(ms - 1);
        const before = ends.length;
        await vi.advanceTimersByTimeAsync(1);
        return ends.length - before;
      };
      expect(await retry(1_000)).toBe(1);
      expect(await retry(2_000)).toBe(1);
      expect(await retry(4_000)).toBe(1);
      // An event resets the delay.
      changes.at(-1)!();
      expect(await retry(1_000)).toBe(1);
      for (const ms of [2_000, 4_000, 8_000, 16_000]) expect(await retry(ms)).toBe(1);
      expect(await retry(30_000)).toBe(1);
      expect(await retry(30_000)).toBe(1);
      x.daemon.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows sessions started from a session shown here", async () => {
    const x = setup(
      [
        session("ses_1", { workspaceId: null, cwd: "/a" }),
        session("ses_2", {
          workspaceId: null,
          cwd: "/b",
          startedBy: { kind: "session", sessionId: "ses_1" },
        }),
        session("ses_3", {
          workspaceId: null,
          cwd: "/c",
          startedBy: { kind: "session", sessionId: "ses_2" },
        }),
        session("ses_4", { workspaceId: null, cwd: "/d" }),
      ],
      {},
    );
    x.bound.value = "off";
    await x.daemon.reconcile();
    expect(x.driver.opened).toEqual([]);
    x.addView("ses_1", { auto: false });
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => [r.argv.at(-1), r.title])).toEqual([
      ["ses_2", "↳ Title ses_2"],
      ["ses_3", "↳ Title ses_3"],
    ]);
  });

  it("follows sessions started from a pifi run pane here, and finds it in the focused pane", async () => {
    const x = setup([
      session("ses_run", { runtime: "idle", launch: "terminal" }),
      session("ses_kid", { startedBy: { kind: "session", sessionId: "ses_run" } }),
    ]);
    x.bound.value = "off";
    // `pifi run` in a pane registers that pane as a view of its session, like `pifi tui`.
    const run = x.addView("ses_run", { auto: false, paneId: "w9:p1" });
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_kid"]);
    expect(x.killed).toEqual([]);
    // Mirroring nothing, an automatic view of another session closes like any unwanted one.
    const auto = x.addView("ses_other");
    await x.daemon.reconcile();
    expect(x.killed).toEqual([auto.pid]);
    // One you opened stays.
    const other = x.addView("ses_other", { auto: false });
    await x.daemon.reconcile();
    expect(x.killed).toEqual([auto.pid]);
    x.driver.focused = run.paneId;
    expect(await x.daemon.focusedSession()).toBe("ses_run");
    x.driver.focused = other.paneId;
    expect(await x.daemon.focusedSession()).toBe("ses_other");
    x.driver.attached = false;
    expect(await x.daemon.focusedSession()).toBeNull();
  });

  it("opens at most six per pass", async () => {
    let now = Date.parse("2026-11-03T00:00:00Z");
    const many = Array.from({ length: 8 }, (_, i) =>
      session(`ses_${i}`, { workspaceId: null, cwd: `/w${i}` }),
    );
    const x = setup(many, { now: () => now });
    await x.daemon.reconcile();
    expect(x.driver.opened).toHaveLength(MAX_OPENS_PER_PASS);
    expect(x.logs).toContain("2 more sessions open on the next pass");
    for (const r of x.driver.opened) x.addView(r.argv.at(-1)!);
    now += 1000;
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(many.map((s) => s.id));
  });

  it("stopped sessions are not opened unless unread", async () => {
    const x = setup([
      session("ses_1", { runtime: "stopped", workspaceId: null, cwd: "/a" }),
      session("ses_2", {
        runtime: "stopped",
        workspaceId: null,
        cwd: "/b",
        unreadSince: "2026-11-02T00:00:00Z",
      }),
      session("ses_3", { runtime: "running", workspaceId: null, cwd: "/c" }),
    ]);
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_2", "ses_3"]);
  });

  it("a restored but held view counts as present", async () => {
    const x = setup([session("ses_1"), session("ses_2", { workspaceId: null, cwd: "/b" })]);
    x.driver.heldViews = async () => ["ses_1"];
    await x.daemon.reconcile();
    expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_2"]);
  });

  it("passes again when a pending open or a new session may open", async () => {
    const x = setup([session("ses_1", { createdAt: new Date(Date.now() - 4_800).toISOString() })], {
      now: Date.now,
    });
    x.daemon.start();
    try {
      await x.daemon.idle();
      expect(x.driver.opened).toEqual([]);
      await new Promise((r) => setTimeout(r, 600));
      await x.daemon.idle();
      expect(x.driver.opened.map((r) => r.argv.at(-1))).toEqual(["ses_1"]);
    } finally {
      x.daemon.stop();
    }
  });

  it("open once previews already-open sessions and confirms opened ones", async () => {
    const x = setup([
      session("ses_1"),
      session("ses_2"),
      session("ses_3"),
      session("ses_4", { runtime: "stopped", terminal: false }),
    ]);
    x.bound.value = "off";
    x.addView("ses_1", { auto: false });
    const signal = new AbortController().signal;
    const deadline = Date.now() + 60_000;
    const preview = await x.daemon.openOnce(
      "preview",
      ["ses_1", "ses_2", "ses_3", "ses_4", "ses_x"],
      signal,
      deadline,
    );
    expect(preview).toEqual([
      { sessionId: "ses_1", status: "already", reason: "Already open here" },
      { sessionId: "ses_2", status: "open" },
      { sessionId: "ses_3", status: "open" },
      { sessionId: "ses_4", status: "unavailable", reason: "Not running in a terminal" },
      { sessionId: "ses_x", status: "unavailable", reason: "Not known to this client" },
    ]);
    expect(x.driver.opened).toEqual([]);

    // ses_2's view registers; ses_3's never does.
    const open = x.daemon.openOnce("open", ["ses_2", "ses_3"], signal, deadline);
    await new Promise((r) => setTimeout(r, 30));
    x.addView("ses_2", { auto: false });
    expect(await open).toEqual([
      { sessionId: "ses_2", status: "opened" },
      {
        sessionId: "ses_3",
        status: "unconfirmed",
        reason: "Its tab opened, but it has not shown the session yet",
      },
    ]);
    expect(x.driver.opened.map((r) => [r.argv, r.auto])).toEqual([
      [["sh", "/state/pifi-herdr", "tui", "--client", CID, "--", "ses_2"], false],
      [["sh", "/state/pifi-herdr", "tui", "--client", CID, "--", "ses_3"], false],
    ]);
    // A repeat finds it opening or open.
    const again = await x.daemon.openOnce("preview", ["ses_2", "ses_3"], signal, deadline);
    expect(again.map((r) => r.status)).toEqual(["already", "already"]);
  });

  it("open once reports a driver failure without stopping the others", async () => {
    const x = setup([session("ses_1"), session("ses_2")]);
    const signal = new AbortController().signal;
    let n = 0;
    x.driver.open = async (req) => {
      if (n++ === 0) throw new Error("x".repeat(300));
      x.driver.opened.push(req);
      x.addView(req.argv.at(-1)!, { auto: false });
    };
    const rows = await x.daemon.openOnce("open", ["ses_1", "ses_2"], signal, Date.now() + 60_000);
    expect(rows[0]).toEqual({ sessionId: "ses_1", status: "failed", reason: "x".repeat(120) });
    expect(rows[1]).toEqual({ sessionId: "ses_2", status: "opened" });
  });
});
