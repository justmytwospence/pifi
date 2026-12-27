// @module-tag slow
// @module-tag compat
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { terminalSupport } from "@pifi/pi-runtime";
import { type AdapterContribution, validateContribution } from "@pifi/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CompatHarness,
  compatSkipReason,
  expectNoUnsupportedWait,
  legacyBoundAdapter,
  notices,
  pluginDir,
  pluginInfo,
  portableSuite,
  recordResult,
  startCompatHarness,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();

describe.skipIf(skip !== null)(`status-footer compat${skip ? ` (${skip})` : ""}`, () => {
  let h: CompatHarness;
  const results: Record<string, any> = {};

  beforeAll(async () => {
    h = await startCompatHarness({ plugins: ["pi-status-footer"] });
  });
  afterAll(async () => {
    recordResult("status-footer", { plugin: pluginInfo(["pi-status-footer"]), ...results });
    await h?.dispose();
  });

  it("discovers the status-footer adapter via plugin tier and renders subscription usage as a composer.tracker", async () => {
    const s = await h.startSession();
    if (await legacyBoundAdapter(h, s, "pi-status-footer", "status-footer")) {
      results.legacyDiscovery = true;
      return;
    }
    const { adapters } = h.agent.supervisor.sessionAdapters(s.id);
    const found = adapters.find((a) => a.id === "status-footer");
    expect(found).toMatchObject({ id: "status-footer", status: "active", tier: "plugin" });

    // Exercise the loaded plugin adapter directly via its exported hooks on v2 and pre-v2 contexts.
    const adapterUrl = pathToFileURL(
      join(pluginDir("pi-status-footer"), "src/pifi/adapter.ts"),
    ).href;
    const { default: loaded } = await import(adapterUrl);
    const state = new Map<string, unknown>();
    const contributions = new Map<string, unknown>();
    const v2Ctx = {
      features: ["adapter.trackers.v1", "ui.nodes.v2"] as const,
      state: {
        get: (k: string) => state.get(k),
        set: (k: string, v: unknown) => void state.set(k, v),
        delete: (k: string) => void state.delete(k),
        keys: () => [...state.keys()],
      },
      setContribution: (id: string, c: unknown) => {
        if (c === null) contributions.delete(id);
        else contributions.set(id, c);
      },
    };
    expect(
      loaded.onStatus("subscription-usage", "Claude · 5h 78% (resets 1h) · week 22%", v2Ctx),
    ).toBe(true);
    expect(contributions.get("subscription-usage")).toMatchObject({
      placement: "composer.tracker",
      title: "Claude",
      tracker: { count: "5h 78% · week 22%", status: "attention" },
    });
    expect(
      loaded.onStatus("subscription-usage", "Claude · 5h 78%", { ...v2Ctx, features: [] }),
    ).toBe(false);
    // With `quota.windows.v1` a newer footer also hands over the readings; an older one shows the
    // same tracker without them. Nothing here depends on which this is.
    const observedAt = 1_800_000_000_000;
    const week = { key: "week", label: "week", usedPct: 22, usedPctExact: 22.4, observedAt };
    loaded.onPluginState?.(
      "subscription-usage",
      { provider: "Claude", providerId: "anthropic", source: "pi", windows: [week] },
      { ...v2Ctx, features: [...v2Ctx.features, "quota.windows.v1"] },
    );
    const handed = contributions.get("subscription-usage") as AdapterContribution;
    const { descriptor } = validateContribution("subscription-usage", handed);
    results.quota = descriptor.tracker?.quota !== undefined;
    if (results.quota) {
      expect(descriptor.tracker!.quota).toEqual({
        provider: "anthropic",
        source: "pi",
        windows: [{ key: "week", label: "week", usedPct: 22.4, observedAt }],
      });
      loaded.onRestore(v2Ctx);
      expect(contributions.get("subscription-usage")).not.toHaveProperty("tracker.quota");
    }
    results.discovered = true;
  });
});

const terminalSkip =
  skip ??
  (!portableSuite()
    ? "suite has no remote surfaces"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
describe.skipIf(terminalSkip !== null)(
  `status-footer commands${terminalSkip ? ` (${terminalSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({
        plugins: ["pi-status-footer"],
        script: [],
        terminalSessions: true,
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    it("runs the status command from the composer", async () => {
      const s = await h.startSession();
      const run = async (command: string, notice: string) => {
        const from = s.uiRequests.length;
        await s.prompt(command);
        await waitFor(() => notices(s, from).includes(notice), 15000, `${command} notice`);
      };
      await run("/status", "Model: mock/mock-1");
      await run("/status working off", "Working row disabled");
      await run("/status working on", "Working row enabled");
      expectNoUnsupportedWait(s);
    }, 90000);
  },
);
