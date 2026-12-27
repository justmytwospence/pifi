import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateUINode } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import portableExtension from "../e2e/fixtures/portable-extension.js";

type Answer = { kind: string; actionId?: string; values?: Record<string, unknown> };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pifi-portable-fixture-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const outcomes = () =>
  readFileSync(join(dir, "e2e-outcomes.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

/** Run the fixture tool with a host that answers each dialog in turn, or without a host. */
async function run(answers: Answer[] | null, successor = false, name = "fixture_rollout") {
  let tool: any;
  const shown: any[] = [];
  const widgets: string[][] = [];
  const pi = {
    registerTool: (t: any) => {
      if (t.name === name) tool = t;
    },
    events: {
      emit: (_channel: string, probe: any) => {
        if (!answers) return;
        probe.ui = {
          present: async (spec: any) => {
            shown.push(spec);
            return answers.shift() ?? { kind: "cancel" };
          },
        };
      },
    },
  };
  portableExtension(pi, { waitMs: 0, tickMs: 5 });
  const ctx = { ui: { setWidget: (_key: string, lines: string[]) => widgets.push(lines) } };
  const result = tool.execute("call", { id: "run", successor }, undefined, undefined, ctx);
  return { result: await result, shown, widgets };
}

const approve = { kind: "action", actionId: "approve" };

describe("portable e2e fixture", () => {
  it("fails and records it when no host offers portable dialogs", async () => {
    await expect(run(null)).rejects.toThrow("unavailable");
    expect(outcomes()).toEqual([{ id: "run", step: "decision", outcome: "unavailable" }]);
  });

  it("shows progress after approval and records the stop", async () => {
    const { shown, widgets } = await run([approve, { kind: "action", actionId: "stop" }]);
    expect(shown.map((s) => s.title)).toEqual([
      "Allow this change to the deployment script?",
      "Rollout is running",
    ]);
    for (const spec of shown) expect(() => validateUINode(spec.presentation)).not.toThrow();
    expect(widgets.at(0)).toEqual(["Rollout run", "Step 1 of 5"]);
    expect(widgets.at(-1)).toEqual(["Rollout run", "Rollout stopped"]);
    expect(outcomes().map((o) => `${o.step}:${o.outcome}`)).toEqual([
      "decision:approved",
      "rollout:stopped",
    ]);
  });

  it("records a block and its note without starting anything", async () => {
    const { shown, widgets } = await run([
      { kind: "action", actionId: "block" },
      { kind: "form", values: { note: "later" } },
    ]);
    expect(() => validateUINode(shown[1].presentation)).not.toThrow();
    expect(widgets).toEqual([]);
    expect(outcomes()).toEqual([
      { id: "run", step: "decision", outcome: "blocked", note: "later" },
    ]);
  });

  it.each<Answer>([{ kind: "cancel" }, { kind: "action", actionId: "other" }])(
    "allows nothing for $kind $actionId",
    async (answer) => {
      const { shown, widgets } = await run([answer]);
      expect(shown).toHaveLength(1);
      expect(widgets).toEqual([]);
      expect(outcomes()).toEqual([{ id: "run", step: "decision", outcome: "cancelled" }]);
    },
  );

  it("shows a plan as one form with nothing chosen, and records exactly what was sent", async () => {
    const values = { model: "m0", action: "implement" };
    const { shown } = await run([{ kind: "form", values }], false, "fixture_plan");
    expect(() => validateUINode(shown[0].presentation)).not.toThrow();
    const form = shown[0].presentation.children.at(-1);
    expect(form.fields.find((f: any) => f.name === "action").initial).toBeUndefined();
    expect(outcomes()).toEqual([{ id: "run", step: "plan", outcome: "implement", values }]);
  });

  it("asks for the successor separately", async () => {
    await run([approve, { kind: "action", actionId: "block" }], true);
    expect(outcomes().map((o) => `${o.step}:${o.outcome}`)).toEqual([
      "decision:approved",
      "second:blocked",
    ]);
  });
});
