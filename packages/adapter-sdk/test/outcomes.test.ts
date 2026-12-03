import { describe, expect, it } from "vitest";
import { type AdapterEffect, AdapterRegistry, type ServerAdapter } from "../src/index.js";
import { inline } from "./helpers.js";

function open(...servers: ServerAdapter[]) {
  const effects: AdapterEffect[] = [];
  const registry = new AdapterRegistry();
  registry.setAdapters(servers.map((s, i) => inline(`a${i}`, s)));
  const session = registry.openSession({ sessionId: "ses_1", emit: (e) => effects.push(e) });
  return { session, effects };
}

describe("action outcomes and plugin state", () => {
  it("passes a valid outcome through and drops an invalid one", async () => {
    const { session } = open({
      onAction: (id) =>
        id === "ok"
          ? { message: "Done", tone: "success" }
          : id === "long"
            ? { message: "x".repeat(301) }
            : ("nope" as never),
    });
    expect(await session.onAction("a0", "ok", undefined)).toMatchObject({
      ok: true,
      outcome: { message: "Done", tone: "success" },
    });
    expect(await session.onAction("a0", "long", undefined)).toEqual({ ok: true });
    expect(await session.onAction("a0", "x", undefined)).toEqual({ ok: true });
  });

  it("collects commands inside an action and emits them outside one", async () => {
    const { session, effects } = open({
      onAction: (_id, _p, ctx) => ctx.runCommand("/mode plan"),
    });
    const r = await session.onAction("a0", "go", undefined);
    expect(r).toMatchObject({ ok: true, commands: ["/mode plan"] });
    expect(effects.filter((e) => e.type === "command")).toHaveLength(0);
  });

  it("delivers plugin state to every adapter", async () => {
    const seen: unknown[] = [];
    const { session } = open(
      { onPluginState: (k, v) => void seen.push(["a", k, v]) },
      { onPluginState: (k, v) => void seen.push(["b", k, v]) },
    );
    await session.onPluginState("tool-gate", { x: 1 });
    expect(seen).toEqual([
      ["a", "tool-gate", { x: 1 }],
      ["b", "tool-gate", { x: 1 }],
    ]);
  });
});

describe("custom renderer for session panels", () => {
  it("uses the frame only for a panel that carries renderer state", async () => {
    const effects: AdapterEffect[] = [];
    const registry = new AdapterRegistry();
    registry.setAdapters([
      {
        ...inline("r", {
          onToolStart(_e, ctx) {
            const base = {
              placement: "session.panel" as const,
              title: "T",
              node: { t: "text" as const, text: "x" },
              mobileFallback: "x",
            };
            ctx.setContribution("portable", base);
            ctx.setContribution("framed", { ...base, state: { n: 1 } });
          },
        }),
        webRendererPath: "/tmp/r.html",
      },
    ]);
    const session = registry.openSession({ sessionId: "s", emit: (e) => effects.push(e) });
    await session.onToolStart({ toolCallId: "c", name: "x", args: {} });
    const by = (id: string) =>
      effects.find((e) => e.type === "panel" && e.contribution?.id === id) as {
        webRenderer: boolean;
      };
    expect(by("portable").webRenderer).toBe(false);
    expect(by("framed").webRenderer).toBe(true);
  });
});
