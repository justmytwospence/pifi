/**
 * E2E-only Pi extension for a plugin PiFi knows nothing about: no adapter, only the public
 * `pifi.remote-ui.v1` probe (`present`) and Pi's own `setWidget` text. `fixture_rollout` asks
 * for a decision, shows progress and offers to stop it (or, with `successor`, asks for a second
 * decision). Every answer it actually receives is appended to `e2e-outcomes.jsonl` in the Pi
 * agent directory; nothing is assumed when there is no answer.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function record(entry) {
  const dir = process.env.PI_CODING_AGENT_DIR;
  if (!dir) throw new Error("fixture_rollout needs an isolated PI_CODING_AGENT_DIR");
  appendFileSync(join(dir, "e2e-outcomes.jsonl"), `${JSON.stringify(entry)}\n`);
}

/** `present`, once a host has enabled it for this terminal; null if none does in time. */
async function presenter(pi, signal, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const probe = { version: 1 };
    pi.events.emit("pifi.remote-ui.v1", probe);
    if (typeof probe.ui?.present === "function") return probe.ui;
    if (signal?.aborted || Date.now() >= end) return null;
    await delay(100);
  }
}

function approval(title, command) {
  return {
    version: 1,
    title,
    kind: "approval",
    display: "dock",
    presentation: {
      t: "section",
      title: "Deployment change",
      children: [
        { t: "code", text: command, lang: "sh" },
        {
          t: "actions",
          actions: [
            { id: "approve", label: "Approve", tone: "primary" },
            { id: "block", label: "Block", tone: "danger" },
          ],
        },
      ],
    },
  };
}

const blockNote = {
  version: 1,
  title: "Why block this change?",
  kind: "question",
  display: "dock",
  presentation: {
    t: "form",
    formId: "block-note",
    fields: [{ kind: "text", name: "note", label: "Note", multiline: true }],
    submitLabel: "Send note",
  },
};

const stopRequest = {
  version: 1,
  title: "Rollout is running",
  kind: "question",
  display: "dock",
  presentation: {
    t: "actions",
    actions: [{ id: "stop", label: "Stop rollout", tone: "danger" }],
  },
};

/** Only the two declared actions count; anything else, cancel included, allows nothing. */
function decision(answer) {
  if (answer?.kind !== "action") return "cancelled";
  if (answer.actionId === "approve") return "approved";
  return answer.actionId === "block" ? "blocked" : "cancelled";
}

export default function portableExtension(pi, { waitMs = 10_000, tickMs = 500 } = {}) {
  pi.registerTool({
    name: "fixture_rollout",
    label: "Fixture rollout",
    description: "Ask before a pretend deployment, then show its progress.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, successor: { type: "boolean" } },
      required: ["id"],
    },
    async execute(_callId, { id, successor }, signal, _update, ctx) {
      const done = (text) => ({ content: [{ type: "text", text }], details: {} });
      const ui = await presenter(pi, signal, waitMs);
      if (!ui) {
        record({ id, step: "decision", outcome: "unavailable" });
        throw new Error("Portable dialogs are unavailable; nothing was run.");
      }
      const ask = (spec) => ui.present(spec, { signal });

      const first = decision(
        await ask(
          approval("Allow this change to the deployment script?", `./deploy.sh --release ${id}`),
        ),
      );
      if (first === "blocked") {
        const answer = await ask(blockNote);
        const note = answer?.kind === "form" ? String(answer.values?.note ?? "") : "";
        record({ id, step: "decision", outcome: first, note });
        return done(`Blocked: ${note || "no note"}`);
      }
      record({ id, step: "decision", outcome: first });
      if (successor) {
        const second = decision(
          await ask(approval("Allow the follow-up restart?", `./deploy.sh --restart ${id}`)),
        );
        record({ id, step: "second", outcome: second });
        return done(`Decisions: ${first}, ${second}.`);
      }
      if (first !== "approved") return done("Not approved.");

      let ticks = 1;
      const progress = () => ctx.ui.setWidget("rollout", [`Rollout ${id}`, `Step ${ticks} of 5`]);
      progress();
      // Stays short of done until someone stops it.
      const timer = setInterval(() => {
        ticks = Math.min(4, ticks + 1);
        progress();
      }, tickMs);
      try {
        const answer = await ask(stopRequest);
        const stopped = answer?.kind === "action" && answer.actionId === "stop";
        const outcome = stopped ? "stopped" : "dismissed";
        clearInterval(timer);
        ctx.ui.setWidget("rollout", [`Rollout ${id}`, `Rollout ${outcome}`]);
        record({ id, step: "rollout", outcome });
        return done(`Rollout ${outcome}.`);
      } finally {
        clearInterval(timer);
      }
    },
  });
}
