// @module-tag slow
// @module-tag compat
import { terminalSupport } from "@pifi/pi-runtime";
import { type MockScript, when } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CompatHarness,
  commandView,
  compatSkipReason,
  declaredTool,
  expectNoUnsupportedWait,
  legacyBoundAdapter,
  nextDialog,
  notices,
  pluginInfo,
  portableSuite,
  recordResult,
  startCompatHarness,
  textResponse,
  viewCommand,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();

const todo = (args: Record<string, unknown>) => ({
  toolCalls: [{ name: "todo", arguments: args }],
});
let step = 0;
const steps = [
  todo({ action: "create", subject: "Write the compat tests" }),
  todo({ action: "create", subject: "Update the docs" }),
  todo({ action: "update", id: 1, status: "in_progress", activeForm: "writing compat tests" }),
];

const script: MockScript = [
  {
    when: when.userSays("plan the work"),
    reply: () => {
      step = 0;
      return steps[0]!;
    },
  },
  {
    when: when.toolResult("todo"),
    reply: () => (++step < steps.length ? steps[step]! : { text: "planned" }),
  },
];

describe.skipIf(skip !== null)(`todo tracker compat${skip ? ` (${skip})` : ""}`, () => {
  let h: CompatHarness;
  const results: Record<string, any> = {};
  beforeAll(async () => {
    h = await startCompatHarness({ plugins: ["pi-todo"], script });
  });
  afterAll(async () => {
    recordResult("todo-panel", { plugin: pluginInfo(["pi-todo"]), ...results });
    await h?.dispose();
  });

  it("todo tool results update the Todo tracker", async () => {
    const s = await h.startSession();
    const before = s.settledCount();
    await s.prompt("please plan the work");
    await s.waitSettled(before);

    const schema = declaredTool(h.mock, "todo")?.parameters;
    results.schemaActions = schema?.properties?.action?.enum;
    expect(schema?.properties?.action?.enum).toEqual(expect.arrayContaining(["create", "update"]));
    const ends = s.toolEnds("todo");
    results.toolEnds = ends;
    expect(ends).toHaveLength(3);
    for (const e of ends) expect(e.isError).toBe(false);
    if (await legacyBoundAdapter(h, s, "pi-todo", "todo")) {
      expect(JSON.stringify(ends)).toContain("Write the compat tests");
      expect(s.panels().filter((p) => p.adapterId === "todo")).toEqual([]);
      return;
    }

    // On a contract v2 host the adapter publishes a tracker instead of a panel.
    const mine = () => s.panels().filter((p) => p.adapterId === "todo" && p.node);
    const tracker = mine().find((p) => p.contribution?.id === "todo-tracker");
    results.tracker = tracker;
    expect(
      tracker,
      JSON.stringify({ panels: s.panels(), adapters: h.agent.supervisor.sessionAdapters(s.id) }),
    ).toBeTruthy();
    // Published by the adapter pi-todo ships, loaded through the plugin tier.
    expect(h.adapter("todo")).toMatchObject({ tier: "plugin" });
    expect(tracker).toMatchObject({
      title: "Todo",
      contribution: {
        placement: "composer.tracker",
        tracker: { count: "0/2", status: "idle" },
      },
      node: {
        t: "checklist",
        items: [
          { text: "Write the compat tests", state: "doing" },
          { text: "Update the docs", state: "todo" },
        ],
      },
      mobileFallback: "[~] Write the compat tests\n[ ] Update the docs",
    });
    // Suites before the badge was dropped also publish one on the session's row.
    const badge = mine().find((p) => p.contribution?.id === "todo-badge");
    results.badge = badge ?? null;
    if (badge) {
      expect(badge).toMatchObject({
        contribution: { placement: "session.badge" },
        node: { t: "badge", text: "Todo 0/2" },
      });
    }
    // The tracker replaces the old panel and pill; they are not shown beside it.
    expect(
      mine().filter(
        (p) =>
          p.contribution?.placement === "session.panel" ||
          p.contribution?.placement === "composer.pill",
      ),
    ).toEqual([]);
    // The tracker was published after each call (three updates of its slot).
    const updates = h.coord
      .eventsOf("panel.updated", s.id)
      .map((e) => e.data as any)
      .filter((p) => p.adapterId === "todo" && p.contribution?.id === "todo-tracker");
    expect(updates.length).toBeGreaterThanOrEqual(3);
  });
});

const portableSkip =
  skip ??
  (!portableSuite()
    ? "suite has no remote surfaces"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
describe.skipIf(portableSkip !== null)(
  `todo web actions${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({ plugins: ["pi-todo"], script, terminalSessions: true });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    it("views and updates todos from the web view", async () => {
      const s = await h.startSession();
      const before = s.settledCount();
      await s.prompt("please plan the work");
      await s.waitSettled(before);
      const seen = new Set<string>();
      const item = (id: number) => commandView(s, `/todos show ${id}`);
      const titles = async () => (await commandView(s, "/todos")).actions.map((a) => a.label);
      /** Run a command and wait for the notice it ends with. */
      const run = async (command: string, notice: RegExp) => {
        const from = s.uiRequests.length;
        await s.prompt(command);
        await waitFor(() => notice.test(notices(s, from)), 15000, `notice ${notice}`);
      };
      const list = await commandView(s, "/todos");
      expect(list.actions.map((a) => a.label)).toEqual([
        "#1 Write the compat tests",
        "#2 Update the docs",
      ]);

      // Start the second; a button from before the change cannot change it afterwards.
      const stale = await commandView(s, viewCommand(list, "#2 Update the docs"));
      await run(viewCommand(stale, "Start"), /Updated todo #2/);
      expect(JSON.stringify((await item(2)).body)).toContain("Status: active");
      await run(viewCommand(stale, "Done"), /changed since it was shown/);

      await run(viewCommand(await item(2), "Pause"), /Updated todo #2/);

      await s.prompt(viewCommand(await item(2), "Edit"));
      const editor = await nextDialog(s, seen, "todo editor");
      expect(await s.answer(editor, textResponse(editor, "Update the guides"))).toMatchObject({
        status: "answered",
      });
      await waitFor(
        () => JSON.stringify(s.panels()).includes("Update the guides"),
        15000,
        "tracker after edit",
      ).catch(async (err) => {
        // An adapter disabled by an old Pi publishes no tracker; the view is authoritative.
        if ((await titles()).includes("#2 Update the guides")) return;
        throw err;
      });
      expect(await titles()).toContain("#2 Update the guides");

      await run(viewCommand(await item(2), "Done"), /Updated todo #2/);
      expect((await item(2)).actions.map((a) => a.label)).not.toContain("Done");

      for (const confirmed of [false, true]) {
        await s.prompt(viewCommand(await item(1), "Delete"));
        const card = await nextDialog(s, seen, "delete confirmation");
        await s.answer(card, { kind: "confirm", confirmed });
        const end = Date.now() + 15000;
        const want = (t: string[]) => t.includes("#1 Write the compat tests") !== confirmed;
        while (!want(await titles())) {
          if (Date.now() > end) throw new Error(`delete ${confirmed} did not settle`);
        }
      }
      expectNoUnsupportedWait(s);
    }, 120000);
  },
);
