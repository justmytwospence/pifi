import { describe, expect, it } from "vitest";
import { adapterFits, CONTRACT_MATCHES, claimFits, contextFits } from "../src/contract-check.js";
import {
  ADAPTER_FEATURES,
  type AdapterEffect,
  AdapterRegistry,
  type Claim,
  type ServerAdapter,
} from "../src/index.js";
import { inline } from "./helpers.js";

function open(server: ServerAdapter) {
  const effects: AdapterEffect[] = [];
  const registry = new AdapterRegistry();
  registry.setAdapters([inline("v2", server)]);
  const session = registry.openSession({ sessionId: "ses_1", emit: (e) => effects.push(e) });
  return { session, effects };
}
const select = { id: "r1", method: "select", title: "Pick", options: ["a", "b"] } as const;

describe("adapter contract v2", () => {
  it("keeps the copyable contract types equal to the SDK's", () => {
    expect(Object.values(CONTRACT_MATCHES).every((v) => v === true)).toBe(true);
    expect([adapterFits, contextFits, claimFits].every((f) => typeof f === "function")).toBe(true);
  });

  it("tells every hook which features the host has", async () => {
    let seen: readonly string[] | undefined;
    const { session } = open({
      onToolStart(_e, ctx) {
        seen = ctx.features;
      },
    });
    await session.onToolStart({ toolCallId: "c1", name: "x", args: {} });
    expect(seen).toEqual([...ADAPTER_FEATURES]);
  });

  it("returns the first valid tool view and disables an adapter that returns an invalid one", async () => {
    const { session } = open({
      toolView(tool) {
        return tool.name === "todo"
          ? { verb: "Updated todo", meta: ["2/5"], hide: false }
          : undefined;
      },
    });
    expect(await session.toolView({ toolCallId: "c", name: "todo", args: {} })).toEqual({
      adapterId: "v2",
      view: { verb: "Updated todo", meta: ["2/5"], hide: false },
    });
    expect(await session.toolView({ toolCallId: "c", name: "other", args: {} })).toBeUndefined();

    const bad = open({ toolView: () => ({ verb: "x".repeat(41) }) });
    expect(await bad.session.toolView({ toolCallId: "c", name: "todo", args: {} })).toBeUndefined();
    expect(bad.session.statuses()[0]).toMatchObject({ status: "disabled" });
    expect(bad.effects.some((e) => e.type === "diagnostic" && e.level === "error")).toBe(true);
  });

  it("carries a claim's kind and names the dialog's tool call only when it is certain", async () => {
    const { session } = open({
      claimInteraction: () => ({
        title: "Pick",
        kind: "question",
        presentation: { t: "text", text: "p" },
        toPiResponse: () => ({ value: "a" }),
      }),
    });
    const none = await session.onUiRequest(select);
    expect(none.kind === "claim" && none.claim.kind).toBe("question");
    expect(none.kind === "claim" && none.toolCallId).toBeUndefined();

    await session.onToolStart({ toolCallId: "c1", name: "ask", args: {} });
    const one = await session.onUiRequest(select);
    expect(one.kind === "claim" && one.toolCallId).toBe("c1");

    await session.onToolStart({ toolCallId: "c2", name: "bash", args: {} });
    const two = await session.onUiRequest(select);
    expect(two.kind === "claim" && two.toolCallId).toBeUndefined();
  });

  it("uses the claim's owner when it names a running call, and refuses an unknown kind", async () => {
    const { session } = open({
      claimInteraction: () => ({
        title: "Allow?",
        kind: "approval",
        ownerToolCallId: "c2",
        presentation: { t: "text", text: "p" },
        toPiResponse: () => ({ value: "a" }),
      }),
    });
    await session.onToolStart({ toolCallId: "c1", name: "a", args: {} });
    await session.onToolStart({ toolCallId: "c2", name: "b", args: {} });
    const r = await session.onUiRequest(select);
    expect(r).toMatchObject({ kind: "claim", toolCallId: "c2", claim: { kind: "approval" } });

    const bad = open({
      claimInteraction: () =>
        ({
          title: "x",
          kind: "survey",
          presentation: { t: "text", text: "p" },
          toPiResponse: () => ({ value: "a" }),
        }) as unknown as Claim,
    });
    const generic = await bad.session.onUiRequest(select);
    expect(generic).toMatchObject({ kind: "claim", adapterId: null });
    expect(bad.session.statuses()[0]).toMatchObject({ status: "disabled" });
  });

  it("carries a claim's display and refuses an unknown one", async () => {
    const { session } = open({
      claimInteraction: () => ({
        title: "Pick",
        display: "full",
        presentation: { t: "text", text: "p" },
        toPiResponse: () => ({ value: "a" }),
      }),
    });
    const r = await session.onUiRequest(select);
    expect(r.kind === "claim" && r.claim.display).toBe("full");

    const bad = open({
      claimInteraction: () =>
        ({
          title: "x",
          display: "huge",
          presentation: { t: "text", text: "p" },
          toPiResponse: () => ({ value: "a" }),
        }) as unknown as Claim,
    });
    const generic = await bad.session.onUiRequest(select);
    expect(generic).toMatchObject({ kind: "claim", adapterId: null });
    expect(bad.session.statuses()[0]).toMatchObject({ status: "disabled" });
  });

  it("accepts trackers, badges, suggestions and the new nodes in contributions and cards", async () => {
    const { session, effects } = open({
      onToolStart(_e, ctx) {
        expect(ctx.features).toContain("composer.suggestions.v1");
        ctx.setContribution("t", {
          placement: "composer.tracker",
          title: "Todo",
          mobileFallback: "1/2",
          node: { t: "checklist", items: [{ text: "a", state: "done" }] },
          tracker: { count: "1/2", status: "running" },
        });
        ctx.setContribution("b", {
          placement: "session.badge",
          title: "Mode",
          mobileFallback: "plan",
          node: { t: "badge", text: "plan" },
        });
        ctx.setContribution("s", {
          placement: "composer.suggestion",
          title: "Next prompt",
          mobileFallback: "ship it",
          node: { t: "text", text: "ship it" },
          suggestion: { text: "ship it", kind: "prompt" },
        });
      },
      toolCard: () => ({ t: "facts", items: [{ label: "k", value: "v" }] }),
    });
    await session.onToolStart({ toolCallId: "c1", name: "x", args: {} });
    const panels = effects.filter((e) => e.type === "panel");
    expect(panels.map((p) => p.type === "panel" && p.contribution?.placement)).toEqual([
      "composer.tracker",
      "session.badge",
      "composer.suggestion",
    ]);
    expect(await session.toolCard({ toolCallId: "c1", name: "x", args: {} })).toMatchObject({
      node: { t: "facts" },
    });
  });

  it("publishes a suggestion's terminal signal and refuses any other input", async () => {
    const publish = async (suggestion: { accept?: string; submit?: string }) => {
      const { session, effects } = open({
        onToolStart(_e, ctx) {
          expect(ctx.features).toContain("composer.suggestions.v2");
          ctx.setContribution("s", {
            placement: "composer.suggestion",
            title: "Suggested command",
            mobileFallback: "!i make",
            node: { t: "code", text: "!i make" },
            suggestion: { text: "!i make", kind: "command", ...suggestion },
          });
        },
      });
      await session.onToolStart({ toolCallId: "c1", name: "x", args: {} });
      return effects.flatMap((e) => (e.type === "panel" ? [e.contribution?.suggestion] : []));
    };
    const signal = "\x1b[>7733;42~";
    expect(await publish({ accept: signal })).toMatchObject([{ accept: signal }]);
    expect(await publish({ submit: signal })).toMatchObject([{ submit: signal }]);
    expect(await publish({ accept: "\t" })).toEqual([]);
    expect(await publish({ submit: `${signal}\r` })).toEqual([]);
    expect(await publish({ accept: signal, submit: signal })).toEqual([]);
  });

  it("dispatches slash commands via ctx.runCommand only inside onAction", async () => {
    const { session, effects } = open({
      onToolStart(_e, ctx) {
        expect(ctx.features).toContain("adapter.commands.v1");
        // Refused outside onAction (warning diagnostic, no command emitted).
        ctx.runCommand("/mode plan");
      },
      onAction(actionId, _payload, ctx) {
        if (actionId === "plan") ctx.runCommand("/mode plan");
        if (actionId === "bad") ctx.runCommand("not a slash command");
      },
    });
    await session.onToolStart({ toolCallId: "c1", name: "x", args: {} });
    expect(effects.filter((e) => e.type === "command")).toHaveLength(0);
    expect(
      effects.some(
        (e) => e.type === "diagnostic" && e.message.includes("only allowed inside onAction"),
      ),
    ).toBe(true);
    // Inside an action the commands are collected for the host to run, not emitted.
    expect(await session.onAction("v2", "plan", undefined)).toMatchObject({
      ok: true,
      commands: ["/mode plan"],
    });
    expect(effects.filter((e) => e.type === "command")).toHaveLength(0);
    const bad = await session.onAction("v2", "bad", undefined);
    expect(bad.ok).toBe(false);
  });
});
