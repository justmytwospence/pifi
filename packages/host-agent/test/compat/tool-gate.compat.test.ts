// @module-tag slow
// @module-tag compat
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { terminalSupport } from "@pifi/pi-runtime";
import type { Interaction } from "@pifi/protocol";
import { type MockScript, when } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CompatHarness,
  type CompatSession,
  compatSkipReason,
  expectNoUnsupportedWait,
  expectRefused,
  formOf,
  formResponse,
  legacyBoundAdapter,
  nextDialog,
  notices,
  pluginInfo,
  portableSuite,
  recordResult,
  selectResponse,
  startCompatHarness,
  textResponse,
  toolItem,
  uiNodes,
  waitFor,
} from "./helpers.js";

const skip = compatSkipReason();

const script: MockScript = [
  {
    // The gate can append its settings reminder after the human message.
    when: (r) =>
      r.lastRole === "user" &&
      !r.messages.some((m) => m.role === "tool") &&
      r.messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes("say hello")),
    reply: { toolCalls: [{ name: "bash", arguments: { command: "echo hello" } }] },
  },
  { when: when.toolResult("bash"), reply: (r) => ({ text: `bash said: ${r.lastText}` }) },
];

/**
 * pi-tool-gate has no manual approval mode: `/approvals` offers only Auto and Yolo, and in Auto
 * the gate judges each call itself (offline, with no judge reachable, it auto-approves). The
 * offline way to make it ask the user is a permission rule of kind `ask`, added for this session
 * with `/gate rules add ask Bash(echo:*) --scope session`; a matching call is held and the user is
 * asked, without consulting the judge.
 */
describe.skipIf(skip !== null)(`tool-gate compat${skip ? ` (${skip})` : ""}`, () => {
  let h: CompatHarness;
  const results: Record<string, any> = {};
  beforeAll(async () => {
    // The harness gives Pi an empty HOME: the plugin reads user-level config from <agent dir>/tool-gate.json and per-project config from <agent dir>/projects/.
    h = await startCompatHarness({ plugins: ["pi-tool-gate"], script });
  });
  afterAll(async () => {
    recordResult("tool-gate", { plugin: pluginInfo(["pi-tool-gate"]), ...results });
    await h?.dispose();
  });

  it("renders the approval card for an ask-rule bash call and Block blocks it", async () => {
    const s = await h.startSession();

    // /approvals: a plain select answered through the generic renderer (kept on Auto).
    const approvals = s.prompt("/approvals");
    await waitFor(
      () => s.latestInteractions().some((i) => i.state === "pending"),
      15000,
      "approvals select",
    );
    const modeSelect = s.latestInteractions().find((i) => i.state === "pending")!;
    results.approvalsRequest = s.uiRequests.find((r) => r.method === "select") as any;
    expect(modeSelect).toMatchObject({
      adapterId: null,
      title: expect.stringMatching(/^Approvals(?: · Permission prompts: on)?$/),
      source: { kind: "extension_ui", method: "select" },
    });
    const presentation = modeSelect.presentation as any;
    const form =
      presentation.t === "form"
        ? presentation
        : presentation.children.find((n: any) => n.t === "form");
    expect(form).toMatchObject({ t: "form", formId: "generic" });
    const modes = form.fields[0].options.map((o: any) => o.value);
    results.approvalModes = modes;
    expect(modes).toContain("Auto");
    // Answered through the routed `session.answer` command while the `/approvals` prompt is still
    // running: Pi answers a /command prompt only after its handler, which waits on this select, so
    // the answer must not queue behind the prompt (control lane in CommandRouter).
    expect(await s.answer(modeSelect, { kind: "form", values: { value: "Auto" } })).toMatchObject({
      status: "answered",
    });
    expect(await approvals).toMatchObject({ disposition: expect.any(String) });
    expect(s.uiResponses.find((r) => r.id === results.approvalsRequest?.id)?.body).toEqual({
      value: "Auto",
    });

    // An ask rule for this session makes the gate ask the user (no judge, no network).
    const n0 = s.uiRequests.length;
    await s.prompt("/gate rules add ask Bash(echo:*) --scope session");
    await waitFor(
      () => s.uiRequests.slice(n0).some((r) => r.method === "notify"),
      10000,
      "rule notice",
    );
    expect(s.uiRequests.slice(n0).find((r) => r.method === "notify")?.message).toContain(
      "Added to ask: Bash(echo:*)",
    );

    const before = s.settledCount();
    await s.prompt("please say hello");
    let card: Interaction | undefined;
    try {
      await waitFor(
        () => {
          card = s.latestInteractions().find((i) => i.state === "pending");
          return card !== undefined;
        },
        30000,
        "approval card",
      );
    } finally {
      results.rawUiRequests = structuredClone(s.uiRequests);
      results.toolEnds = s.toolEnds("bash");
      results.modelRequests = h.mock.requests;
      results.adapters = h.agent.supervisor.sessionAdapters(s.id);
    }
    const raw = s.uiRequests.find((r) => r.method === "select" && r.title.startsWith("Allow"));
    results.approvalRequest = raw;
    if (await legacyBoundAdapter(h, s, "pi-tool-gate", "tool-gate")) {
      expect(card).toMatchObject({ adapterId: null });
      expect(raw.options).toContain("Block");
      expect(await s.answer(card!, { kind: "form", values: { value: "Block" } })).toMatchObject({
        status: "answered",
      });
      await s.waitSettled(before);
      expect(s.uiResponses.find((r) => r.id === raw.id)?.body).toEqual({ value: "Block" });
      expect(s.toolEnds("bash").at(-1)?.isError).toBe(true);
      expect(toolItem(s, "bash")?.data.status).toBe("error");
      return;
    }
    expect(card).toMatchObject({
      adapterId: "tool-gate",
      title: "Allow this call? bash",
      presentation: { t: "section", title: "Allow this call?" },
    });
    // Claimed by the adapter pi-tool-gate ships, loaded through the plugin tier.
    expect(h.adapter("tool-gate")).toMatchObject({ tier: "plugin" });
    const children = (card!.presentation as any).children as any[];
    const table = children.find((c) => c.t === "table");
    const rows = Object.fromEntries(table.rows as [string, string][]);
    expect(rows).toMatchObject({ Action: "bash", Target: "echo hello" });
    expect(rows.Held).toContain("Bash(echo:*)");
    const actions = children.find((c) => c.t === "actions").actions as any[];
    expect(actions.map((a) => a.label)).toEqual(raw.options);
    const block = actions.find((a) => a.label === "Block");
    expect(block).toMatchObject({ tone: "danger" });

    expect(await s.answer(card!, { kind: "action", actionId: block.id })).toMatchObject({
      status: "answered",
    });
    await s.waitSettled(before);
    expect(s.uiResponses.find((r) => r.id === raw.id)?.body).toEqual({ value: "Block" });
    const end = s.toolEnds("bash").at(-1);
    results.blockedToolEnd = end;
    expect(end?.isError).toBe(true);
    expect(JSON.stringify(end?.result)).toContain("declined");
    expect(toolItem(s, "bash")?.data.status).toBe("error");
    // The ask rule decided it: no System 1 judge was consulted.
    expect(raw.title).toContain("matches the ask rule");
    expect(
      s.piEvents.some(
        (e) => e.type === "entry_appended" && e.entry?.customType === "system1:decision",
      ),
    ).toBe(false);
  });
});

const terminalSkip = skip ?? (!terminalSupport().ok ? "terminal support unavailable" : null);
describe.skipIf(terminalSkip !== null)(
  `tool-gate terminal compat${terminalSkip ? ` (${terminalSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({ plugins: ["pi-tool-gate"], script, terminalSessions: true });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    async function approval(s: CompatSession) {
      const n0 = s.uiRequests.length;
      await s.prompt("/gate rules add ask Bash(echo:*) --scope session");
      await waitFor(
        () =>
          s.uiRequests
            .slice(n0)
            .some((r) => r.method === "notify" && r.message.includes("Added to ask: Bash(echo:*)")),
        10000,
        "rule notice",
      );
      const before = s.settledCount();
      await s.prompt("please say hello");
      const mirror = existsSync(join(h.suiteDir, "packages/pi-tool-gate/src/pifi-remote.ts"));
      await waitFor(
        () =>
          s
            .latestInteractions()
            .some((i) => (mirror ? i.state === "pending" : i.source.kind === "unsupported_custom")),
        30000,
        "terminal approval",
      );
      if (!mirror) {
        expect(s.latestInteractions().some((i) => i.source.kind === "unsupported_custom")).toBe(
          true,
        );
        expect(s.latestInteractions().filter((i) => i.state === "pending")).toEqual([]);
        return null;
      }
      const pending = s.latestInteractions().filter((i) => i.state === "pending");
      expect(pending).toHaveLength(1);
      expect(s.latestInteractions().filter((i) => i.source.kind === "unsupported_custom")).toEqual(
        [],
      );
      const card = pending[0]!;
      const portable = portableSuite();
      const legacy = !portable && (await legacyBoundAdapter(h, s, "pi-tool-gate", "tool-gate"));
      if (portable) {
        // A typed dialog needs no adapter; the plugin built it from the held call itself.
        expect(card).toMatchObject({ adapterId: null, kind: "approval" });
        const facts = (card.presentation as any).children.find((c: any) => c.t === "facts");
        expect(facts.items).toContainEqual(
          expect.objectContaining({ label: "Directory", value: h.pi.cwd }),
        );
      } else if (legacy) {
        expect(card).toMatchObject({
          adapterId: null,
          source: { kind: "extension_ui", method: "select" },
        });
      } else {
        expect(card).toMatchObject({ adapterId: "tool-gate", kind: "approval" });
        const facts = (card.presentation as any).children.find((c: any) => c.t === "facts");
        expect(facts.items).toContainEqual(
          expect.objectContaining({ label: "Directory", value: h.pi.cwd }),
        );
      }
      const response = (label: string) => {
        if (legacy) return { kind: "form" as const, values: { value: label } };
        const actions = (card.presentation as any).children.find(
          (c: any) => c.t === "actions",
        ).actions;
        const action = actions.find((a: any) => a.label === label);
        expect(action).toBeDefined();
        return { kind: "action" as const, actionId: action.id as string };
      };
      return { card, before, response };
    }

    it("blocks a held terminal call from the web", async () => {
      const s = await h.startSession();
      const a = await approval(s);
      if (!a) return;
      expect(await s.answer(a.card, a.response("Block"))).toMatchObject({ status: "answered" });
      await s.waitSettled(a.before);
      expect(s.toolEnds("bash")).toHaveLength(1);
      expect(s.toolEnds("bash")[0].isError).toBe(true);
    }, 90000);

    it("lets native Escape win in a terminal-started session", async () => {
      const s = await h.startLaunchedSession();
      const a = await approval(s);
      if (!a) return;
      await waitFor(
        () => s.terminal.output().includes("Allow once"),
        15000,
        "native approval screen",
      );
      s.terminal.write("\x1b");
      await waitFor(
        () =>
          s.latestInteractions().some((i) => i.id === a.card.id && i.resolution?.by === "terminal"),
        15000,
        "terminal resolution",
      );
      expect(await s.answer(a.card, a.response("Allow once"))).toMatchObject({
        status: "already_answered",
      });
      await s.waitSettled(a.before);
      expect(s.toolEnds("bash")).toHaveLength(1);
      expect(s.toolEnds("bash")[0].isError).toBe(true);
      expect(JSON.stringify(s.toolEnds("bash")[0].result)).not.toContain("hello\n");
    }, 90000);

    it("lets the web allow a terminal-started session's call without native input", async () => {
      const s = await h.startLaunchedSession();
      const a = await approval(s);
      if (!a) return;
      await waitFor(
        () => s.terminal.output().includes("Allow once"),
        15000,
        "native approval screen",
      );
      expect(await s.answer(a.card, a.response("Allow once"))).toMatchObject({
        status: "answered",
      });
      await s.waitSettled(a.before);
      expect(s.toolEnds("bash")).toHaveLength(1);
      expect(s.toolEnds("bash")[0].isError).toBe(false);
      expect(JSON.stringify(s.toolEnds("bash")[0].result)).toContain("hello");
      expect(await s.answer(a.card, a.response("Allow once"))).toMatchObject({
        status: "already_answered",
      });
    }, 90000);
  },
);

/** The newest `<<command>>` the user asked for that has no tool result yet. */
function requested(r: { messages: any[] }): string | undefined {
  const at = r.messages.findLastIndex(
    (m) => m.role === "user" && /<<[^<>]+>>/.test(JSON.stringify(m.content)),
  );
  if (at < 0 || r.messages.slice(at).some((m) => m.role === "tool")) return undefined;
  return JSON.stringify(r.messages[at].content).match(/<<([^<>]+)>>/)?.[1];
}
const actionScript: MockScript = [
  {
    when: (r) => requested(r) !== undefined,
    reply: (r) => ({ toolCalls: [{ name: "bash", arguments: { command: requested(r) } }] }),
  },
  { when: when.toolResult("bash"), reply: { text: "done" } },
];

/** Every file under `dir`, concatenated, for finding what the gate persisted. */
function contents(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"))
    .join("\n");
}

const portableSkip = terminalSkip ?? (!portableSuite() ? "suite has no typed dialogs" : null);
describe.skipIf(portableSkip !== null)(
  `tool-gate typed approval actions${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      // Manual approvals: every held call asks the user and offers rules, with no judge involved.
      h = await startCompatHarness({
        plugins: ["pi-tool-gate"],
        script: actionScript,
        terminalSessions: true,
        agentFiles: { "tool-gate.json": JSON.stringify({ defaultApproval: "manual" }) },
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    async function hold(command: string, session?: CompatSession, seen = new Set<string>()) {
      const s = session ?? (await h.startSession());
      const before = s.settledCount();
      await s.prompt(`please run <<${command}>>`);
      const card = await nextDialog(s, seen, `approval for ${command}`);
      expect(card).toMatchObject({ adapterId: null, kind: "approval" });
      expect(JSON.stringify(card.presentation)).toContain(command);
      return { s, card, before, seen };
    }
    const act = (actionId: string) => ({ kind: "action" as const, actionId });
    const made = (name: string) => existsSync(join(h.pi.cwd, name));

    async function finished(s: CompatSession, before: number, blocked: boolean) {
      await s.waitSettled(before);
      expectNoUnsupportedWait(s);
      const end = s.toolEnds("bash").at(-1);
      expect(end?.isError).toBe(blocked);
      return JSON.stringify(end?.result);
    }

    it("answers a typed approval in a terminal session and runs only what was allowed", async () => {
      const a = await hold("mkdir gate-once");
      expect(await a.s.answer(a.card, act("allow-once"))).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, false);
      expect(made("gate-once")).toBe(true);
      expect(await a.s.answer(a.card, act("allow-once"))).toMatchObject({
        status: "already_answered",
      });
    }, 90000);

    it("blocks a held call", async () => {
      const a = await hold("mkdir gate-block");
      expect(await a.s.answer(a.card, act("block"))).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, true);
      expect(made("gate-block")).toBe(false);
    }, 90000);

    it("refuses a fabricated action and never allows on cancel", async () => {
      const a = await hold("mkdir gate-cancel");
      await expectRefused(h, a.s, a.card, act("allow-everything"));
      expect(await a.s.answer(a.card, { kind: "cancel" })).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, true);
      expect(made("gate-cancel")).toBe(false);
    }, 90000);

    it("blocks with a typed message for the agent", async () => {
      const a = await hold("mkdir gate-message");
      expect(await a.s.answer(a.card, act("block-message"))).toMatchObject({ status: "answered" });
      const followUp = await nextDialog(a.s, a.seen, "block message");
      expect(
        await a.s.answer(followUp, formResponse(followUp, { message: "use rsync instead" })),
      ).toMatchObject({ status: "answered" });
      expect(await finished(a.s, a.before, true)).toContain("use rsync instead");
      expect(made("gate-message")).toBe(false);
    }, 90000);

    it("edits the offered rule, shows it for review, then allows it", async () => {
      const a = await hold("ln -sf /dev/null gate-edit");
      expect(await a.s.answer(a.card, act("edit-rule"))).toMatchObject({ status: "answered" });
      const editor = await nextDialog(a.s, a.seen, "rule editor");
      const field = formOf(editor).fields.find((f) => f.name === "rule");
      expect(field).toMatchObject({ kind: "text", prefill: expect.any(String) });
      expect(await a.s.answer(editor, formResponse(editor, { rule: "Bash(ln:*)" }))).toMatchObject({
        status: "answered",
      });
      const review = await nextDialog(a.s, a.seen, "edited rule review");
      expect(JSON.stringify(review.presentation)).toContain("Bash(ln:*)");
      expect(made("gate-edit")).toBe(false);
      expect(await a.s.answer(review, act("allow-session"))).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, false);
    }, 90000);

    it("allows a rule for this session and does not ask again", async () => {
      const a = await hold("mkdir -p gate-session");
      expect(await a.s.answer(a.card, act("allow-session"))).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, false);
      const cards = a.s.latestInteractions().length;
      const next = a.s.settledCount();
      await a.s.prompt("please run <<mkdir -p gate-session>>");
      await finished(a.s, next, false);
      expect(a.s.latestInteractions()).toHaveLength(cards);
    }, 90000);

    it("allows a rule for the project and persists it", async () => {
      const a = await hold("touch gate-project");
      expect(await a.s.answer(a.card, act("allow-project"))).toMatchObject({ status: "answered" });
      await finished(a.s, a.before, false);
      expect(contents(join(h.pi.agentDir, "projects"))).toContain("touch");
      const s = await h.startSession();
      const before = s.settledCount();
      await s.prompt("please run <<touch gate-project>>");
      await finished(s, before, false);
      expect(s.latestInteractions()).toEqual([]);
    }, 90000);

    it("allows a rule everywhere and persists it for the user", async () => {
      const a = await hold("cp /dev/null gate-everywhere");
      expect(await a.s.answer(a.card, act("allow-everywhere"))).toMatchObject({
        status: "answered",
      });
      await finished(a.s, a.before, false);
      expect(readFileSync(join(h.pi.agentDir, "tool-gate.json"), "utf8")).toContain("cp");
    }, 90000);
  },
);

describe.skipIf(portableSkip !== null)(
  `tool-gate composer controls${portableSkip ? ` (${portableSkip})` : ""}`,
  () => {
    let h: CompatHarness;
    beforeAll(async () => {
      h = await startCompatHarness({
        plugins: ["pi-tool-gate"],
        script: actionScript,
        terminalSessions: true,
      });
    });
    afterAll(async () => {
      await h?.dispose();
    });

    /** The workflow and approval choices the Mode tracker shows as active. */
    const activeModes = (s: CompatSession) =>
      s
        .panels()
        .filter((p) => p.adapterId === "tool-gate" && p.node)
        .flatMap((p) => uiNodes(p.node!))
        .flatMap((n) => (n.t === "actions" ? n.actions : []))
        .filter((a) => a.active)
        .map((a) => a.id);

    it("answers the mode offer through a generic dialog", async () => {
      const s = await h.startSession();
      const seen = new Set<string>();
      const sent = s.prompt("/mode");
      const offer = await nextDialog(s, seen, "mode picker");
      expect(offer.adapterId).toBeNull();
      expect(await s.answer(offer, selectResponse(offer, /chat/i))).toMatchObject({
        status: "answered",
      });
      await sent;
      const from = s.uiRequests.length;
      await s.prompt("/gate status");
      await waitFor(() => /chat/i.test(notices(s, from)), 15000, "chat workflow in status");
      expectNoUnsupportedWait(s);
    }, 90000);

    it("switches workflow and approvals from the composer", async () => {
      const s = await h.startSession();
      if (await legacyBoundAdapter(h, s, "pi-tool-gate", "tool-gate")) {
        const from = s.uiRequests.length;
        await s.prompt("/mode chat");
        await s.prompt("/approvals yolo");
        await s.prompt("/gate status");
        await waitFor(() => /chat/i.test(notices(s, from)), 15000, "modes in status");
        return;
      }
      await waitFor(() => activeModes(s).length > 0, 15000, "mode tracker");
      for (const actionId of ["workflow:chat", "approvals:yolo", "workflow:work"]) {
        await h.coord.ok({
          type: "session.adapterAction",
          sessionId: s.id,
          adapterId: "tool-gate",
          actionId,
          payload: null,
        });
        await waitFor(() => activeModes(s).includes(actionId), 15000, `${actionId} active`);
      }
      expect(activeModes(s)).toEqual(expect.arrayContaining(["workflow:work", "approvals:yolo"]));
      expectNoUnsupportedWait(s);
    }, 90000);

    it("manages permission rules through generic dialogs", async () => {
      const s = await h.startSession();
      const seen = new Set<string>();
      const answer = async (
        label: string,
        make: (i: Interaction) => Parameters<CompatSession["answer"]>[1],
      ) => {
        const card = await nextDialog(s, seen, label);
        expect(await s.answer(card, make(card))).toMatchObject({ status: "answered" });
      };
      const rule = "Bash(cat:*)";

      let from = s.uiRequests.length;
      let sent = s.prompt("/gate rules");
      await answer("rules list", (i) => selectResponse(i, /^Add a rule/));
      await answer("which list", (i) => selectResponse(i, /^allow$/));
      await answer("which scope", (i) => selectResponse(i, /This session/));
      await answer("rule text", (i) => textResponse(i, rule));
      await sent;
      await waitFor(() => notices(s, from).includes(rule), 15000, "rule added");

      from = s.uiRequests.length;
      sent = s.prompt("/gate rules");
      await answer("rules list", (i) => selectResponse(i, /cat:\*/));
      await answer("rule menu", (i) => selectResponse(i, /^Remove$/));
      await sent;
      await waitFor(() => /Removed from allow/.test(notices(s, from)), 15000, "rule removed");
      expectNoUnsupportedWait(s);
    }, 120000);
  },
);
