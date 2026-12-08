/**
 * The demo's Pi plugin: a `checklist` tool that keeps a plan visible. The adapter next to it
 * (adapters/demo-checklist) turns the status it publishes into a panel and a tracker in PiFi.
 */
export default function demoChecklist(pi) {
  pi.registerTool({
    name: "checklist",
    label: "Checklist",
    description: "Show the plan as a checklist.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { text: { type: "string" }, done: { type: "boolean" } },
            required: ["text", "done"],
          },
        },
      },
      required: ["items"],
    },
    async execute(_id, params, _signal, _update, ctx) {
      const items = params.items ?? [];
      ctx.ui.setStatus("demo-checklist", JSON.stringify(items));
      const done = items.filter((i) => i.done).length;
      return { content: [{ type: "text", text: `${done} of ${items.length} done` }], details: {} };
    },
  });
}
