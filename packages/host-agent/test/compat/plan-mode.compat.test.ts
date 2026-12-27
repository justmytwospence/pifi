// @module-tag slow
// @module-tag compat
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { terminalSupport } from "@pifi/pi-runtime";
import { type MockScript, when } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CompatHarness,
  type CompatSession,
  compatSkipReason,
  expectNoUnsupportedWait,
  formOf,
  formResponse,
  legacyBoundAdapter,
  nextDialog,
  pluginInfo,
  portableSuite,
  recordResult,
  startCompatHarness,
  toolItem,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();
const plan = "# Compat plan\n\nKeep workflow authority in the Pi plugin.\n";
const script: MockScript = [
  {
    when: when.userSays("enter planning"),
    reply: { toolCalls: [{ name: "enter_plan_mode", arguments: {} }] },
  },
  { when: when.toolResult("enter_plan_mode"), reply: { text: "Planning is active." } },
  {
    when: when.userSays("review planning"),
    reply: { toolCalls: [{ name: "exit_plan_mode", arguments: {} }] },
  },
  { when: when.toolResult("exit_plan_mode"), reply: { text: "Review finished." } },
];

describe.skipIf(skip !== null)(`plan mode compat${skip ? ` (${skip})` : ""}`, () => {
  for (const terminalSessions of [false, true]) {
    it(`shows the real plan approval and cancellation never implements (${terminalSessions ? "terminal" : "rpc"})`, async () => {
      const h = await startCompatHarness({ plugins: ["pi-plan-mode"], script, terminalSessions });
      try {
        const s = await h.startSession();
        const before = s.settledCount();
        await s.prompt("enter planning");
        await s.waitSettled(before);
        expect(s.toolEnds("enter_plan_mode").at(-1)?.isError).toBe(false);
        const entry = s.piEvents.find(
          (e) => e.type === "entry_appended" && e.entry?.data?.planFile,
        );
        expect(entry?.entry.data.planFile).toEqual(expect.any(String));
        writeFileSync(entry.entry.data.planFile, plan);
        const next = s.settledCount();
        await s.prompt("review planning");
        if (terminalSessions && portableSuite()) {
          const card = await nextDialog(s, new Set(), "typed plan approval");
          expect(card).toMatchObject({ adapterId: null, kind: "plan" });
          expect(JSON.stringify(card.presentation)).toContain(JSON.stringify(plan.trim()));
          expect(await s.answer(card, { kind: "cancel" })).toMatchObject({ status: "answered" });
          await s.waitSettled(next);
          expect(s.toolEnds("exit_plan_mode").at(-1)?.result?.details?.outcome).not.toBe(
            "approved",
          );
          expect(s.toolEnds("bash")).toEqual([]);
          return;
        }
        if (await legacyBoundAdapter(h, s, "pi-plan-mode", "plan-mode")) {
          await waitFor(
            () => s.latestInteractions().some((i) => i.state === "pending"),
            30000,
            "generic plan approval",
          );
          const approval = s.latestInteractions().find((i) => i.state === "pending")!;
          expect(approval.adapterId).toBeNull();
          expect(await s.answer(approval, { kind: "cancel" })).toMatchObject({
            status: "answered",
          });
          await s.waitSettled(next);
          expect(s.toolEnds("exit_plan_mode").at(-1)?.result?.details?.outcome).not.toBe(
            "approved",
          );
          expect(s.latestInteractions().every((i) => i.state !== "pending")).toBe(true);
          expect(s.toolEnds("bash")).toEqual([]);
          return;
        }
        await waitFor(
          () =>
            s
              .latestInteractions()
              .some(
                (i) =>
                  i.state === "pending" &&
                  i.adapterId === "plan-mode" &&
                  JSON.stringify(i.presentation).includes(JSON.stringify(plan.trim())),
              ),
          30000,
          "adapter-owned plan approval (including a late RPC tool update)",
        );
        const approval = s.latestInteractions().find((i) => i.state === "pending")!;
        recordResult(`plan-mode-${terminalSessions ? "terminal" : "rpc"}`, {
          plugin: pluginInfo(["pi-plan-mode"]),
          approval,
          ui: s.uiRequests,
          piEvents: s.piEvents,
          adapters: h.agent.supervisor.sessionAdapters(s.id),
        });
        expect(
          approval,
          JSON.stringify({ ui: s.uiRequests, adapters: h.agent.supervisor.sessionAdapters(s.id) }),
        ).toMatchObject({ adapterId: "plan-mode" });
        expect(JSON.stringify(approval.presentation)).toContain(JSON.stringify(plan.trim()));
        expect(h.adapter("plan-mode")).toMatchObject({ tier: "plugin" });
        // Both legacy panels and portable contributions use the same host panel projection.
        expect(
          s
            .panels()
            .some(
              (p) =>
                p.adapterId === "plan-mode" &&
                JSON.stringify(p.node).includes("Keep workflow authority"),
            ),
        ).toBe(true);
        expect(await s.answer(approval, { kind: "cancel" })).toMatchObject({ status: "answered" });
        await s.waitSettled(next);
        const end = s.toolEnds("exit_plan_mode").at(-1);
        expect(end?.isError).toBe(false);
        expect(end?.result?.details?.outcome).not.toBe("approved");
        expect(s.latestInteractions().every((i) => i.state !== "pending")).toBe(true);
        expect(toolItem(s, "exit_plan_mode")?.data.status).toBe("ok");
        expect(s.toolEnds("bash")).toEqual([]);
      } finally {
        await h.dispose();
      }
    }, 90000);
  }
});

const portableSkip =
  skip ??
  (!portableSuite()
    ? "suite has no typed dialogs"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
describe.skipIf(portableSkip !== null)(
  `plan mode typed review actions${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({
        plugins: ["pi-plan-mode"],
        script,
        terminalSessions: true,
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    /** Enter planning, write the plan and ask for review; the typed approval card. */
    async function review(session?: CompatSession) {
      const s = session ?? (await h.startSession());
      const before = s.settledCount();
      await s.prompt("enter planning");
      await s.waitSettled(before);
      const entry = s.piEvents.find((e) => e.type === "entry_appended" && e.entry?.data?.planFile);
      const planFile = entry?.entry.data.planFile as string;
      writeFileSync(planFile, plan);
      const next = s.settledCount();
      const seen = new Set<string>();
      await s.prompt("review planning");
      const card = await nextDialog(s, seen, "typed plan approval");
      expect(card).toMatchObject({ adapterId: null, kind: "plan" });
      return { s, card, seen, before: next, planFile };
    }

    async function ended(s: CompatSession, before: number) {
      await s.waitSettled(before, 90000);
      expectNoUnsupportedWait(s);
      return s.toolEnds("exit_plan_mode").at(-1)?.result;
    }

    const field = (card: Parameters<typeof formOf>[0], name: string) =>
      formOf(card).fields.find((f) => f.name === name);
    const options = (card: Parameters<typeof formOf>[0], name: string) => {
      const found = field(card, name);
      return found && found.kind !== "text" ? found.options.map((o) => o.value) : [];
    };

    it("shows the whole plan and approves it keeping the conversation", async () => {
      const a = await review();
      expect(JSON.stringify(a.card.presentation)).toContain(JSON.stringify(plan.trim()));
      expect(options(a.card, "action")).toEqual(["implement", "edit", "save", "keep"]);
      // No preselected approval.
      expect(field(a.card, "action")).not.toHaveProperty("initial");
      const response = formResponse(a.card, { action: "implement", context_m0: "keep" });
      expect(await a.s.answer(a.card, response)).toMatchObject({ status: "answered" });
      expect((await ended(a.s, a.before))?.details?.outcome).toBe("approved");
      expect(await a.s.answer(a.card, response)).toMatchObject({ status: "already_answered" });
    }, 120000);

    it("approves with the chosen reasoning effort and a compacted context", async () => {
      const s = await h.startSession();
      await h.coord.ok({
        type: "session.setModel",
        sessionId: s.id,
        provider: "mock",
        modelId: "mock-2",
      });
      const a = await review(s);
      expect(options(a.card, "effort_m0")).toContain("high");
      expect(options(a.card, "context_m0")).toEqual(["keep", "clear"]);
      const requests = h.mock.requests.length;
      expect(
        await s.answer(
          a.card,
          formResponse(a.card, { action: "implement", effort_m0: "high", context_m0: "clear" }),
        ),
      ).toMatchObject({ status: "answered" });
      await ended(s, a.before);
      await waitFor(
        () => h.mock.requests.slice(requests).some((r) => r.body?.reasoning_effort === "high"),
        60000,
        "implementation request at the chosen effort",
      );
    }, 150000);

    it("keeps planning and returns the typed feedback to the model", async () => {
      const a = await review();
      expect(
        await a.s.answer(
          a.card,
          formResponse(a.card, { action: "keep", feedback: "cover the rollback path" }),
        ),
      ).toMatchObject({ status: "answered" });
      const result = await ended(a.s, a.before);
      expect(result?.details?.outcome).not.toBe("approved");
      expect(JSON.stringify(result?.content)).toContain("cover the rollback path");
      expect(a.s.toolEnds("bash")).toEqual([]);
    }, 120000);

    it("edits the plan in the editor dialog without starting implementation", async () => {
      const a = await review();
      expect(await a.s.answer(a.card, formResponse(a.card, { action: "edit" }))).toMatchObject({
        status: "answered",
      });
      const editor = await nextDialog(a.s, a.seen, "plan editor");
      const text = formOf(editor).fields.find((f) => f.kind === "text")!;
      expect(text).toMatchObject({ prefill: expect.stringContaining("Compat plan") });
      const revised = "# Compat plan\n\nRevised from the phone.";
      expect(
        await a.s.answer(editor, formResponse(editor, { [text.name]: revised })),
      ).toMatchObject({ status: "answered" });
      // An edit returns to review; it never starts implementing.
      const again = await nextDialog(a.s, a.seen, "review after edit");
      expect(JSON.stringify(again.presentation)).toContain("Revised from the phone.");
      expect(readFileSync(a.planFile, "utf8")).toContain("Revised from the phone.");
      expect(await a.s.answer(again, { kind: "cancel" })).toMatchObject({ status: "answered" });
      expect((await ended(a.s, a.before))?.details?.outcome).not.toBe("approved");
    }, 120000);

    it("names the saved plan from a typed dialog", async () => {
      const a = await review();
      expect(await a.s.answer(a.card, formResponse(a.card, { action: "save" }))).toMatchObject({
        status: "answered",
      });
      const name = await nextDialog(a.s, a.seen, "plan name");
      expect(await a.s.answer(name, formResponse(name, { name: "compat-saved" }))).toMatchObject({
        status: "answered",
      });
      const result = await ended(a.s, a.before);
      expect(result?.details?.outcome).not.toBe("approved");
      const saved = join(h.pi.agentDir, "plans", "compat-saved.md");
      expect(existsSync(saved), readdirSync(h.pi.agentDir).join()).toBe(true);
      expect(readFileSync(saved, "utf8")).toContain("Keep workflow authority");
      expect(a.s.toolEnds("bash")).toEqual([]);
    }, 120000);

    it("starts planning from the composer", async () => {
      const s = await h.startSession();
      await s.prompt("/plan");
      await waitFor(
        () => s.piEvents.some((e) => e.type === "entry_appended" && e.entry?.data?.active === true),
        15000,
        "planning entry",
      );
      expect(s.latestInteractions()).toEqual([]);
      expect(s.toolEnds("bash")).toEqual([]);
    }, 90000);

    it("changes planner settings from typed controls", async () => {
      const s = await h.startSession();
      const settings = () =>
        readdirSync(h.pi.agentDir)
          .filter((name) => name.endsWith(".json"))
          .map((name) => `${name}:${readFileSync(join(h.pi.agentDir, name), "utf8")}`)
          .join("\n");
      const before = settings();
      const seen = new Set<string>();
      const sent = s.prompt("/planners");
      const card = await nextDialog(s, seen, "typed planner settings");
      expect(card.adapterId).toBeNull();
      // Change the first choice that has another value to offer.
      const changed = formOf(card).fields.flatMap((f) => {
        if (f.kind !== "select") return [];
        const other = f.options.find((o) => o.value !== (f.initial ?? f.options[0]?.value));
        return other ? [[f.name, other.value] as const] : [];
      })[0];
      expect(changed, JSON.stringify(card.presentation)).toBeDefined();
      expect(
        await s.answer(card, formResponse(card, Object.fromEntries([changed!]))),
      ).toMatchObject({ status: "answered" });
      await waitFor(() => settings() !== before, 15000, "planner settings written");
      for (const i of s.latestInteractions().filter((i) => i.state === "pending"))
        await s.answer(i, { kind: "cancel" });
      await sent;
      expectNoUnsupportedWait(s);
    }, 90000);

    it("lets the terminal review's cancel win over a later web approval", async () => {
      const s = await h.startLaunchedSession();
      const a = await review(s);
      await waitFor(
        () => s.terminal.output().includes("Implement this plan?"),
        15000,
        "native plan review",
      );
      s.terminal.write("\x1b");
      await waitFor(
        () =>
          s.latestInteractions().some((i) => i.id === a.card.id && i.resolution?.by === "terminal"),
        15000,
        "terminal resolution",
      );
      expect(
        await s.answer(a.card, formResponse(a.card, { action: "implement", context_m0: "keep" })),
      ).toMatchObject({ status: "already_answered" });
      expect((await ended(s, a.before))?.details?.outcome).not.toBe("approved");
    }, 120000);
  },
);
