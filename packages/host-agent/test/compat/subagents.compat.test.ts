// @module-tag slow
// @module-tag compat
import { existsSync } from "node:fs";
import { terminalSupport } from "@pifi/pi-runtime";
import type { TranscriptItem } from "@pifi/protocol";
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
  textResponse,
  viewCommand,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();
const CHILD_TASK = "Reply with the single word pong";

const script: MockScript = [
  // The child Pi inherits PI_CODING_AGENT_DIR, so its model requests reach this mock too.
  { when: when.userSays(CHILD_TASK), reply: { text: "pong" } },
  {
    when: when.userSays("please delegate"),
    reply: {
      toolCalls: [
        {
          name: "subagent",
          arguments: {
            task: CHILD_TASK,
            label: "pong check",
            // Explicit choices, so the plugin does not ask a network classifier to pick them.
            agent: "general",
            model: "mock/mock-1",
            thinking: "off",
          },
        },
      ],
    },
  },
  { when: when.toolResult("subagent"), reply: (r) => ({ text: `subagent said: ${r.lastText}` }) },
];

describe.skipIf(skip !== null)(`subagents compat${skip ? ` (${skip})` : ""}`, () => {
  let h: CompatHarness;
  const results: Record<string, any> = {};
  beforeAll(async () => {
    h = await startCompatHarness({ plugins: ["pi-subagents"], script });
  });
  afterAll(async () => {
    recordResult("subagents", { plugin: pluginInfo(["pi-subagents"]), ...results });
    await h?.dispose();
  });

  it("a subagent run produces a subagent transcript item with its session file", async () => {
    const s = await h.startSession();
    const before = s.settledCount();
    await s.prompt("please delegate this");
    try {
      await s.waitSettled(before, 90000);
    } finally {
      results.toolEnds = s.toolEnds("subagent");
      results.entries = s.piEvents
        .filter((e) => e.type === "entry_appended" && e.entry?.type === "custom")
        .map((e) => e.entry);
      results.childRequests = h.mock.requests
        .filter((r) => r.lastText.includes(CHILD_TASK))
        .map((r) => ({ lastText: r.lastText, tools: r.tools }));
      results.stderr = h.agent.supervisor.managedSession(s.id)?.process?.stderr;
    }
    const end = s.toolEnds("subagent").at(-1);
    expect(end?.isError).toBe(false);
    // No network classifier was consulted (it would leave a system1:decision entry or a
    // `classifier` record on the run).
    expect(results.entries.some((e: any) => e.customType === "system1:decision")).toBe(false);
    expect(end?.result?.details?.runs?.[0]?.classifier).toBeUndefined();
    expect(results.childRequests.length).toBeGreaterThan(0);
    if (await legacyBoundAdapter(h, s, "pi-subagents", "subagents")) {
      expect(s.latestItems().some((i) => i.kind === "subagent")).toBe(false);
      expect(JSON.stringify(end.result)).toContain("pong");
      return;
    }

    const subagentItems = () =>
      s
        .latestItems()
        .filter((i): i is Extract<TranscriptItem, { kind: "subagent" }> => i.kind === "subagent");
    await waitFor(
      () => subagentItems().some((i) => i.data.sessionFile),
      10000,
      "subagent item with sessionFile",
    );
    const item = subagentItems().find((i) => i.data.sessionFile)!;
    results.subagentItem = item;
    expect(item.data).toMatchObject({
      runId: expect.any(String),
      label: expect.any(String),
      linkedSessionId: null,
    });
    // Linked by the adapter pi-subagents ships, loaded through the plugin tier.
    expect(h.adapter("subagents")).toMatchObject({ tier: "plugin" });
    expect(item.data.sessionFile).toMatch(/\.jsonl$/);
    expect(existsSync(item.data.sessionFile!)).toBe(true);
    expect(["done", "running"]).toContain(item.data.status);
  });
});

const portableSkip =
  skip ??
  (!portableSuite()
    ? "suite has no remote surfaces"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
const SLOW_TASK = "Count the sleeping sheep";
const slowScript: MockScript = [
  // Long enough to stop the first run, and to steer the resumed one, while each is mid-request.
  { when: when.userSays(SLOW_TASK), reply: { text: "counted", delayMs: 15000 } },
  {
    when: when.userSays("please delegate slowly"),
    reply: {
      toolCalls: [
        {
          name: "subagent",
          arguments: {
            task: SLOW_TASK,
            label: "sheep",
            agent: "general",
            model: "mock/mock-1",
            thinking: "off",
            async: true,
          },
        },
      ],
    },
  },
  { when: when.toolResult("subagent"), reply: { text: "delegated" } },
];

describe.skipIf(portableSkip !== null)(
  `subagents web actions${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({
        plugins: ["pi-subagents"],
        script: slowScript,
        terminalSessions: true,
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    it("lists runs and stops one from the web view", async () => {
      const s = await h.startSession();
      await s.prompt("please delegate slowly");
      // A background child can keep the parent turn open until the child has finished.
      await waitFor(() => s.toolEnds("subagent").length > 0, 30000, "child registered");
      const seen = new Set<string>();
      /** Poll a view until it offers `label`. */
      const offering = async (command: string, label: RegExp) => {
        const end = Date.now() + 30000;
        for (;;) {
          const view = await commandView(s, command);
          if (view.actions.some((a) => label.test(a.label))) return view;
          if (Date.now() > end) throw new Error(`timed out waiting for ${label} in ${command}`);
        }
      };

      const runs = await offering("/subagents", /^Stop /);
      expect(JSON.stringify(runs.body)).toContain("sheep");
      const open = viewCommand(runs, /^Open .*sheep$/);
      let detail = await offering(open, /^Stop$/);
      const stats = await commandView(s, viewCommand(runs, "Stats"));
      expect(stats.actions.map((a) => a.label)).toContain("Back to runs");

      await s.prompt(viewCommand(detail, "Stop"));
      const confirm = await nextDialog(s, seen, "stop confirmation");
      await s.answer(confirm, { kind: "confirm", confirmed: true });
      detail = await offering(open, /^Resume$/);
      expect(detail.actions.map((a) => a.label)).not.toContain("Stop");

      // Resume starts a new background run; steering it reaches the child's conversation.
      const requests = h.mock.requests.length;
      await s.prompt(viewCommand(detail, "Resume"));
      await waitFor(
        () =>
          h.mock.requests
            .slice(requests)
            .some((r) => JSON.stringify(r.messages).includes(SLOW_TASK)),
        30000,
        "resumed child request",
      );
      const resumed = await offering("/subagents", /^Stop /);
      const resumedDetail = await offering(viewCommand(resumed, /^Open .*\(resumed\)/), /^Steer$/);
      await s.prompt(viewCommand(resumedDetail, "Steer"));
      const message = await nextDialog(s, seen, "steer message");
      expect(await s.answer(message, textResponse(message, "count goats instead"))).toMatchObject({
        status: "answered",
      });
      await waitFor(
        () =>
          h.mock.requests.some((r) => JSON.stringify(r.messages).includes("count goats instead")),
        60000,
        "steered child request",
      );
      expectNoUnsupportedWait(s);
    }, 180000);
  },
);
