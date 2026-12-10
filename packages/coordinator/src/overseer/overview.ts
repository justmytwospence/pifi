import { isInputAttentionReason, type Overview, type ReadOverview } from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { listOverlaps } from "../overlaps.js";
import { getService } from "../services.js";

const MAX_SESSIONS = 200;
const MAX_TASKS = 200;
const MAX_ATTENTION = 100;
const MAX_DECISIONS = 30;

/** PiFi's own record across every project (or one), for the Desk. Reads only. */
export function buildOverview(ctx: CoordinatorContext, args: ReadOverview): Overview {
  const { store } = ctx;
  const inProject = (id: string | null) => !args.projectId || id === args.projectId;
  const attention = store.attention.list("resolved_at IS NULL", [], "created_at");
  const waiting = new Set(
    attention
      .filter((a) => isInputAttentionReason(a.reason))
      .flatMap((a) => (a.sessionId ? [a.sessionId] : [])),
  );
  const sessions = store.sessions
    .list("archived_at IS NULL", [], "last_activity_at DESC")
    .filter((s) => s.role !== "overseer" && s.provenance !== "subagent" && inProject(s.projectId))
    .slice(0, MAX_SESSIONS)
    .map((s) => ({
      id: s.id,
      title: s.title,
      projectId: s.projectId,
      branch: s.workspaceId ? (store.workspaces.get(s.workspaceId)?.branch ?? null) : null,
      runtime: s.runtime,
      needsInput: waiting.has(s.id),
      lastActivityAt: s.lastActivityAt,
      taskId: s.taskId,
    }));
  const overseerIds = new Set(
    store.sessions.list().flatMap((s) => (s.role === "overseer" ? [s.id] : [])),
  );
  return {
    projects: store.projects
      .list()
      .filter((p) => inProject(p.id))
      .map((p) => ({ id: p.id, name: p.name })),
    hosts: store.hosts
      .list()
      .filter((h) => !h.revokedAt)
      .map((h) => ({ id: h.id, name: h.name, online: ctx.hostHub.isConnected(h.id) })),
    sessions,
    tasks: store.tasks
      .list()
      .filter((t) => t.state !== "done" && t.state !== "canceled" && inProject(t.projectId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MAX_TASKS)
      .map((t) => ({
        id: t.id,
        projectId: t.projectId,
        title: t.title,
        state: t.state,
        priority: t.priority,
        blocked: t.blocked !== null,
      })),
    attention: attention
      .filter((a) => !(a.sessionId && overseerIds.has(a.sessionId)) && inProject(a.projectId))
      .slice(-MAX_ATTENTION)
      .map((a) => ({
        id: a.id,
        reason: a.reason,
        sessionId: a.sessionId,
        taskId: a.taskId,
        summary: a.summary,
        createdAt: a.createdAt,
      })),
    dispatchPaused: store.dispatchPaused,
    automations: store.automations
      .list()
      .filter((a) => inProject(a.projectId))
      .map((a) => ({ id: a.id, name: a.name, enabled: a.enabled })),
    overlaps: listOverlaps(store, args.projectId ? [args.projectId] : undefined).map((o) => ({
      projectId: o.projectId,
      branches: o.branches,
      files: o.files,
      conflicts: o.conflicts ?? null,
    })),
    activity: args.projectId ? undefined : getService(ctx, "automationEngine")?.overviewBlock(),
    decisions: getService(ctx, "decisions")
      ?.open()
      .filter((d) => inProject(d.projectId))
      .slice(0, MAX_DECISIONS)
      .map((d) => ({ id: d.id, title: d.title, link: `/attention?decision=${d.id}` })),
    generatedAt: store.nowIso(),
  };
}

/** A short plain-text account of the overview, for wake notices. */
export function overviewSummary(o: Overview): string {
  const names = new Map(o.projects.map((p) => [p.id, p.name]));
  const lines = [
    `${o.sessions.length} open sessions, ${o.tasks.length} open tasks, ${o.attention.length} items need Spencer.`,
    `Hosts: ${o.hosts.map((h) => `${h.name} ${h.online ? "online" : "offline"}`).join(", ") || "none"}.`,
    o.dispatchPaused ? "Dispatch is paused." : "Dispatch is running.",
  ];
  if (o.attention.length) {
    lines.push("Needs Spencer:");
    for (const a of o.attention.slice(-20)) {
      const link = a.sessionId ? `/code/${a.sessionId}` : a.taskId ? `/tasks/${a.taskId}` : "";
      lines.push(`- ${a.reason}: ${a.summary}${link ? ` (${link})` : ""}`);
    }
  }
  if (o.decisions?.length) {
    lines.push("Waiting for Spencer's decision:");
    for (const d of o.decisions) lines.push(`- ${d.title}${d.link ? ` (${d.link})` : ""}`);
  }
  const overlaps = o.overlaps.filter((x) => x.conflicts?.length !== 0);
  if (overlaps.length) {
    lines.push("Branches changing the same files:");
    for (const ov of overlaps.slice(0, 10)) {
      const what = ov.conflicts
        ? `would conflict in (${ov.conflicts.slice(0, 5).join(", ")})`
        : `(${ov.files.slice(0, 5).join(", ")})`;
      lines.push(
        `- ${names.get(ov.projectId) ?? ov.projectId}: ${ov.branches[0]} and ${ov.branches[1]} ${what}`,
      );
    }
  }
  const act = o.activity;
  if (act?.items.length) {
    const n = (g: string) => act.counts[g] ?? 0;
    lines.push(
      `Automations in the last day: ${n("ready")} ready to review, ${n("needs_you")} need Spencer, ${n("held")} held, ${n("failed")} failed.`,
    );
    for (const i of act.items) {
      lines.push(
        `- ${i.state}: ${i.automation}, ${i.project}, ${i.title}${i.link ? ` (${i.link})` : ""}`,
      );
    }
  }
  return lines.join("\n");
}
