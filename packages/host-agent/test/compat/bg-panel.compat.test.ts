// @module-tag slow
// @module-tag compat
import { terminalSupport } from "@pifi/pi-runtime";
import { type MockScript, when } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CompatHarness,
  commandView,
  compatSkipReason,
  expectNoUnsupportedWait,
  legacyBoundAdapter,
  nextDialog,
  pluginInfo,
  portableSuite,
  recordResult,
  startCompatHarness,
  viewCommand,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();

const script: MockScript = [
  {
    when: when.userSays("start the job"),
    reply: {
      toolCalls: [
        {
          name: "bg_run",
          arguments: { command: "sleep 2; echo compat-done", kind: "job", name: "compat" },
        },
      ],
    },
  },
  { when: when.toolResult("bg_run"), reply: { text: "started" } },
  { when: when.always(), reply: { text: "noted" } },
];

describe.skipIf(skip !== null)(`bg tracker compat${skip ? ` (${skip})` : ""}`, () => {
  let h: CompatHarness;
  const results: Record<string, any> = {};
  beforeAll(async () => {
    // The harness gives Pi an empty HOME: pi-bg writes job logs under ~/.pi/agent/bg (it ignores PI_CODING_AGENT_DIR).
    h = await startCompatHarness({ plugins: ["pi-bg"], script });
  });
  afterAll(async () => {
    recordResult("bg-panel", { plugin: pluginInfo(["pi-bg"]), ...results });
    await h?.dispose();
  });

  it("bg_run updates the Background tracker while the job runs and after it ends", async () => {
    const s = await h.startSession();
    const before = s.settledCount();
    await s.prompt("please start the job");
    await s.waitSettled(before);
    const end = s.toolEnds("bg_run").at(-1);
    results.toolEnd = end;
    expect(end?.isError).toBe(false);

    expect(end?.result?.details?.id).toEqual(expect.any(String));
    if (await legacyBoundAdapter(h, s, "pi-bg", "bg")) {
      expect(s.panels().filter((p) => p.adapterId === "bg")).toEqual([]);
      return;
    }

    // On a contract v2 host the adapter publishes a tracker with one row per task, built from
    // the entries pi-bg writes, instead of a panel that parses the status text.
    const isTracker = (p: any) =>
      p.adapterId === "bg" && p.node && p.contribution?.id === "bg-tracker";
    const bgTracker = () => s.panels().find(isTracker) as any;
    const updates = () =>
      h.coord
        .eventsOf("panel.updated", s.id)
        .map((e) => e.data as any)
        .filter(isTracker);
    // The coordinator's events carry what this harness negotiated (a pill for a v1 coordinator);
    // the host's own panel is the v2 shape.
    await waitFor(() => updates().length > 0 && !!bgTracker(), 10000, "bg tracker");
    const running = bgTracker();
    results.runningTracker = running;
    // Published by the adapter pi-bg ships, loaded through the plugin tier (with its renderer).
    expect(h.adapter("bg")).toMatchObject({ tier: "plugin", webRenderer: true });
    expect(running, JSON.stringify(s.panels())).toMatchObject({
      title: "Background",
      contribution: {
        placement: "composer.tracker",
        tracker: { count: "1 running", status: "running", step: "compat" },
      },
      node: {
        t: "rows",
        rows: [{ title: "compat", status: "running", meta: expect.stringMatching(/^for \d+s$/) }],
      },
    });
    // After it exits the plugin marks it done.
    await waitFor(
      () => bgTracker()?.node?.rows?.[0]?.status === "done",
      15000,
      "bg tracker shows the finished job",
    );
    results.uiRequests = s.uiRequests.filter(
      (r) => r.method === "setStatus" || r.method === "setWidget",
    );
    results.finalTracker = bgTracker();
    results.trackerUpdates = updates();
    expect(bgTracker()).toMatchObject({
      contribution: { tracker: { status: "ok" } },
      node: {
        t: "rows",
        rows: [
          {
            title: "compat",
            status: "done",
            tone: "success",
            meta: expect.stringMatching(/^after \d+s$/),
          },
        ],
      },
    });
    expect(bgTracker().contribution.tracker.count).toBeUndefined();
    // The tracker replaces the old panel; it is not shown beside it. The only session panel is
    // the Background tab (`adapter.ui.v3`, from pi-plugins 0.1.126), which older suites lack.
    expect(
      s
        .panels()
        .filter(
          (p) =>
            p.adapterId === "bg" &&
            p.contribution?.placement === "session.panel" &&
            p.contribution.id !== "bg-output",
        ),
    ).toEqual([]);
    expect(updates().length).toBeGreaterThanOrEqual(2);
  });
});

const portableSkip =
  skip ??
  (!portableSuite()
    ? "suite has no remote surfaces"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
const longScript: MockScript = [
  {
    when: when.userSays("start the long job"),
    reply: {
      toolCalls: [
        {
          name: "bg_run",
          arguments: {
            command: "echo bg-output-line; sleep 300",
            name: "compat-long",
            kind: "job",
          },
        },
      ],
    },
  },
  { when: when.toolResult("bg_run"), reply: { text: "started" } },
];

describe.skipIf(portableSkip !== null)(
  `bg web actions${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({
        plugins: ["pi-bg"],
        script: longScript,
        terminalSessions: true,
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    it("lists jobs, reads output and confirms a stop from the web view", async () => {
      const s = await h.startSession();
      await s.prompt("please start the long job");
      // Pi deliberately holds the turn while a job can still wake it. The control must work then.
      await waitFor(() => s.toolEnds("bg_run").length > 0, 15000, "job registered");
      const id = s.toolEnds("bg_run").at(-1)?.result?.details?.id as string;
      const seen = new Set<string>();
      const confirm = async (command: string, confirmed: boolean) => {
        await s.prompt(command);
        const card = await nextDialog(s, seen, `confirmation of ${command}`);
        expect(await s.answer(card, { kind: "confirm", confirmed })).toMatchObject({
          status: "answered",
        });
      };
      /** Poll the task list until `done` holds for it. */
      const list = async (done: (actions: string[]) => boolean, label: string) => {
        const end = Date.now() + 20000;
        for (;;) {
          const view = await commandView(s, "/tasks");
          if (done(view.actions.map((a) => a.label))) return view;
          if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
        }
      };

      let view = await list((a) => a.includes("Stop compat-long"), "running job");
      expect(JSON.stringify(view.body)).toContain("compat-long");
      const output = await commandView(s, viewCommand(view, "Output compat-long"));
      expect(JSON.stringify(output.body)).toContain("bg-output-line");

      // Declining leaves the job running.
      await confirm(viewCommand(view, "Stop compat-long"), false);
      view = await list((a) => a.includes("Stop compat-long"), "still running");

      // The tracker row's Stop asks the same question.
      if (!(await legacyBoundAdapter(h, s, "pi-bg", "bg"))) {
        await h.coord.ok({
          type: "session.adapterAction",
          sessionId: s.id,
          adapterId: "bg",
          actionId: `stop:${id}`,
          payload: null,
        });
        const card = await nextDialog(s, seen, "tracker stop confirmation");
        await s.answer(card, { kind: "confirm", confirmed: false });
        view = await list((a) => a.includes("Stop compat-long"), "running after tracker");
      }

      await confirm(viewCommand(view, "Stop compat-long"), true);
      view = await list((a) => a.includes("Clear ended"), "stopped job");
      expect(view.actions.map((a) => a.label)).not.toContain("Stop compat-long");

      await confirm(viewCommand(view, "Clear ended"), true);
      view = await list((a) => !a.includes("Clear ended"), "cleared list");
      expect(JSON.stringify(view.body)).not.toContain("compat-long");
      expectNoUnsupportedWait(s);
    }, 120000);
  },
);
