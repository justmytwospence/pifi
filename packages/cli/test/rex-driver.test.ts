import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CliStream } from "../src/clients/exec.js";
import { detectPane } from "../src/clients/registry.js";
import { createRexModule, RexDriver, type RexSession, rexName } from "../src/clients/rex.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-rex-driver-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SID = "session:01a1";
const session = (over: Partial<RexSession> = {}): RexSession => ({
  session_id: SID,
  label: "My Work",
  active_window_id: "window:2",
  windows: [
    {
      window_id: "window:1",
      label: "Alone",
      focused_block_id: "block:1",
      layers: [{ blocks: [{ block_id: "block:1" }] }],
    },
    {
      window_id: "window:2",
      label: "Split",
      focused_block_id: "block:3",
      layers: [{ blocks: [{ block_id: "block:2" }] }, { blocks: [{ block_id: "block:3" }] }],
    },
  ],
  clients: [{ info: { kind: "cli" }, connection_state: "connected" }],
  ...over,
});

/** A rex that answers `ls`, `session inspect` and `window new`, and records calls. */
function fakeRex(s: RexSession = session()) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const cmd = args.slice(1, 3).join(" ");
    if (cmd === "ls --json")
      return JSON.stringify({ sessions: [{ session_id: SID, label: s.label }] });
    if (cmd === "session inspect") {
      if (args[3] !== SID) throw new Error(`no session ${args[3]}`);
      return JSON.stringify(s);
    }
    if (cmd === "window new")
      return JSON.stringify({ window_id: "window:9", block_ids: ["block:9"], revision: 4 });
    return "";
  };
  return { calls, run };
}

describe("rex driver", () => {
  it("names the client by the session label", async () => {
    const r = fakeRex();
    const m = createRexModule({ run: r.run });
    expect(rexName(" My Work@home ")).toBe("My-Work-home");
    expect(await m.detect({})).toBeNull();
    expect(await m.detect({ REX_SESSION: SID })).toBeNull();
    expect(await m.detect({ REX_SESSION: SID, REX_BLOCK: "block:1" })).toEqual({
      name: "My-Work",
      paneId: "block:1",
    });
    expect(r.calls.at(-1)).toEqual(["--autostart=false", "session", "inspect", SID, "--json"]);
    expect(await m.sessionName({ REX_SESSION: SID })).toBe("My-Work");
    expect(await m.sessionName({ PIFI_REX_SESSION: "given", REX_SESSION: SID })).toBe("given");
    // No server: not a Rex pane.
    expect(await m.detect({ REX_SESSION: "session:gone", REX_BLOCK: "block:1" })).toBeNull();
    const here = await detectPane(
      { REX_SESSION: SID, REX_BLOCK: "block:1" },
      { machine: "mac", drivers: [m] },
    );
    expect(here).toMatchObject({ clientId: "rex:My-Work@mac", paneId: "block:1" });
  });

  it("window new with --focus=false", async () => {
    const r = fakeRex();
    const d = new RexDriver("My-Work", { run: r.run });
    await d.open({
      argv: ["sh", "/state/pifi-rex", "tui", "ses_1", "--auto"],
      title: "Title ses_1",
      cwd: dir,
      group: { key: "wsp", label: "pifi", checkoutPath: dir },
      auto: true,
    });
    // The label names the session through its id.
    expect(r.calls).toEqual([
      ["--autostart=false", "ls", "--json"],
      [
        "--autostart=false",
        "window",
        "new",
        "-s",
        SID,
        "Title ses_1",
        "-c",
        dir,
        "--focus=false",
        "--json",
        "--",
        "sh",
        "/state/pifi-rex",
        "tui",
        "ses_1",
        "--auto",
      ],
    ]);
    await d.open({
      argv: ["pifi", "tui", "ses_2"],
      title: "Two",
      cwd: "/not/here",
      group: { key: "k", label: "k", checkoutPath: null },
    });
    expect(r.calls.at(-1)).toEqual([
      "--autostart=false",
      "window",
      "new",
      "-s",
      SID,
      "Two",
      "--focus=false",
      "--json",
      "--",
      "pifi",
      "tui",
      "ses_2",
    ]);
  });

  it("attached only with a non-CLI client", async () => {
    const cli = new RexDriver(SID, { run: fakeRex().run });
    expect(await cli.focus()).toEqual({ attached: false, paneId: "block:3" });
    const app = new RexDriver(SID, {
      run: fakeRex(
        session({
          clients: [
            { info: { kind: "cli" }, connection_state: "connected" },
            { info: { kind: "app" }, connection_state: "connected" },
          ],
        }),
      ).run,
    });
    expect((await app.focus()).attached).toBe(true);
    const gone = new RexDriver(SID, {
      run: fakeRex(
        session({ clients: [{ info: { kind: "app" }, connection_state: "disconnected" }] }),
      ).run,
    });
    expect((await gone.focus()).attached).toBe(false);
    expect(await gone.alive()).toBe(true);
    expect(await new RexDriver("session:gone", { run: fakeRex().run }).alive()).toBe(false);
  });

  it("renames only a window with one block", async () => {
    const r = fakeRex();
    const d = new RexDriver(SID, { run: r.run });
    await d.rename("block:1", "New");
    expect(r.calls.at(-1)).toEqual([
      "--autostart=false",
      "window",
      "rename",
      "-s",
      SID,
      "window:1",
      "New",
    ]);
    const n = r.calls.length;
    await d.rename("block:3", "Split stays");
    await d.rename("block:1", "Alone");
    expect(r.calls.slice(n).every((c) => c[1] === "session")).toBe(true);
  });

  it("ignores client_* event noise", async () => {
    let streamed: string[] = [];
    let emit: (l: string) => void = () => {};
    const stream: CliStream = (args, onLine) => {
      streamed = args;
      emit = onLine;
      return { close() {} };
    };
    const d = new RexDriver(SID, { run: fakeRex().run, stream });
    let changes = 0;
    const w = d.watch(
      () => changes++,
      () => {},
    );
    await new Promise((r) => setImmediate(r));
    expect(streamed).toEqual(["--autostart=false", "events", "-s", SID, "--json"]);
    const ev = (type: string) =>
      JSON.stringify({
        type: "session_event",
        payload: { session_id: SID, event: { type, payload: {} } },
      });
    for (const t of [
      "client_connected",
      "client_disconnected",
      "client_connection_changed",
      "block_event",
      "window_label_changed",
      "session_view_changed",
    ])
      emit(ev(t));
    emit("not json");
    expect(changes).toBe(0);
    for (const t of [
      "active_window_changed",
      "window_closed",
      "block_closed",
      "block_owner_changed",
    ])
      emit(ev(t));
    expect(changes).toBe(4);
    w.close();
  });
});
