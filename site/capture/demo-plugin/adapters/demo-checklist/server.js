function nodeOf(items) {
  const next = items.find((i) => !i.done);
  return {
    t: "checklist",
    items: items.map((i) => ({
      text: i.text,
      state: i.done ? "done" : i === next ? "doing" : "todo",
    })),
  };
}

function publish(ctx, items) {
  const done = items.filter((i) => i.done).length;
  const summary = `${done} of ${items.length} done`;
  const next = items.find((i) => !i.done);
  const node = nodeOf(items);
  ctx.setContribution("panel", {
    placement: "session.panel",
    title: "Checklist",
    node,
    mobileFallback: summary,
  });
  ctx.setContribution("tracker", {
    placement: "composer.tracker",
    title: "Checklist",
    node,
    mobileFallback: summary,
    tracker: { count: `${done}/${items.length}`, status: "running", step: next?.text ?? "Done" },
  });
}

export default {
  toolView(tool) {
    if (tool.name !== "checklist") return undefined;
    const items = Array.isArray(tool.args?.items) ? tool.args.items : [];
    const done = items.filter((i) => i.done).length;
    return {
      verb: "Updated the checklist",
      activeVerb: "Updating the checklist",
      target: "",
      meta: [`${done}/${items.length}`],
      detail: nodeOf(items),
    };
  },
  onStatus(key, text, ctx) {
    if (key !== "demo-checklist") return false;
    let items = [];
    try {
      items = JSON.parse(text ?? "[]");
    } catch {}
    if (items.length) publish(ctx, items);
    else {
      ctx.setContribution("panel", null);
      ctx.setContribution("tracker", null);
    }
    return true;
  },
};
