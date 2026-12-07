import {
  type OverseerAction,
  type OverseerActResult,
  PiFiError,
  type Session,
  titleFrom,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { applyMove } from "../routes/tasks.js";
import { requireService } from "../services.js";
import { archiveSession, stopSession } from "../sessions/control.js";
import { createTask } from "../tasks/service.js";
import { canWorkOnProject } from "../work-projects.js";

const ASYNC_ACTIONS = new Set<OverseerAction["action"]>([
  "task.move",
  "scope.sync",
  "issue.open",
  "session.stop",
  "session.archive",
]);

/** Refuse actions on things the Desk must not touch, before anything is recorded. */
export function checkOverseerTarget(ctx: CoordinatorContext, args: OverseerAction): void {
  const { store } = ctx;
  const project = (id: string) => {
    if (!canWorkOnProject(ctx, id)) {
      throw new PiFiError("forbidden", "That project is not available");
    }
  };
  switch (args.action) {
    case "task.create":
      store.projects.require(args.projectId);
      project(args.projectId);
      return;
    case "task.move":
    case "task.priority": {
      const task = store.tasks.require(args.taskId);
      project(task.projectId);
      if (
        args.action === "task.move" &&
        (task.state === "review" || task.state === "in_progress")
      ) {
        throw new PiFiError(
          "invalid_request",
          "Ask PiFi cannot move a task that is running or in review",
        );
      }
      return;
    }
    case "automation.run":
      project(store.automations.require(args.automationId).projectId);
      return;
    case "scope.sync":
      store.scopes.require(args.scopeId);
      return;
    case "issue.open":
      project(store.issues.require(args.issueId).projectId);
      return;
    case "session.stop":
    case "session.archive": {
      const target = store.sessions.require(args.sessionId);
      if (target.role === "overseer") {
        throw new PiFiError("invalid_request", "Ask PiFi cannot act on its own sessions");
      }
      return;
    }
    case "dispatch.pause":
      return;
  }
}

/**
 * One Desk action. Runs inside the agent receipt transaction, so it is synchronous: actions that
 * wait on a host start after the commit, and their outcome arrives in the Desk's inbox.
 */
export function overseerAct(
  ctx: CoordinatorContext,
  caller: Session,
  toolCallId: string,
  args: OverseerAction,
  report: (text: string) => void,
): OverseerActResult & { status: "done" | "started" } {
  const { store } = ctx;
  checkOverseerTarget(ctx, args);
  switch (args.action) {
    case "task.create": {
      const task = createTask(
        { store },
        {
          projectId: args.projectId,
          title: args.title ?? titleFrom(args.objective),
          objective: args.objective,
          acceptanceCriteria: args.acceptance,
          state: "backlog",
        },
        { kind: "manual" },
        { sessionId: caller.id, toolCallId },
      );
      return {
        ok: true,
        action: args.action,
        entity: { kind: "task", id: task.id },
        status: "done",
      };
    }
    case "task.priority": {
      const cur = store.tasks.require(args.taskId);
      store.putTask({
        ...cur,
        priority: args.priority as typeof cur.priority,
        updatedAt: store.nowIso(),
      });
      store.afterCommit(() => requireService(ctx, "dispatcher").schedule());
      return {
        ok: true,
        action: args.action,
        entity: { kind: "task", id: cur.id },
        status: "done",
      };
    }
    case "dispatch.pause":
      store.setDispatchPaused(args.paused);
      if (!args.paused) store.afterCommit(() => requireService(ctx, "dispatcher").schedule());
      return {
        ok: true,
        action: args.action,
        entity: { kind: "dispatch", id: null },
        status: "done",
      };
    case "automation.run": {
      requireService(ctx, "automations").fire(args.automationId, {
        key: `desk:${caller.id}:${toolCallId}`,
        scheduledFor: null,
        payload: {},
      });
      return {
        ok: true,
        action: args.action,
        entity: { kind: "automation", id: args.automationId },
        status: "done",
      };
    }
    default:
      break;
  }
  if (!ASYNC_ACTIONS.has(args.action)) throw new PiFiError("invalid_request", "Unknown action");
  const run = async (): Promise<string> => {
    switch (args.action) {
      case "task.move": {
        const task = await applyMove(ctx, args.taskId, args.to, {});
        return `[${task.title}](/tasks/${task.id}) is now ${task.state}.`;
      }
      case "scope.sync": {
        const scope = await requireService(ctx, "scopeSources").sync(args.scopeId);
        return `Scope ${scope.name} synced.`;
      }
      case "issue.open": {
        const { session } = await requireService(ctx, "scopeSources").openIssue(args.issueId);
        store.tx(() => {
          const cur = store.sessions.get(session.id);
          if (cur && !cur.startedBy) {
            store.putSession({ ...cur, startedBy: { kind: "overseer", sessionId: caller.id } });
          }
        });
        return `Opened [${session.title}](/code/${session.id}).`;
      }
      case "session.stop": {
        const s = await stopSession(ctx, args.sessionId);
        return `Stopped [${s.title}](/code/${s.id}).`;
      }
      case "session.archive": {
        const s = await archiveSession(ctx, args.sessionId);
        return `Archived [${s.title}](/code/${s.id}).`;
      }
      default:
        return "Done.";
    }
  };
  store.afterCommit(() => {
    run()
      .then(
        (text) => report(`[PiFi action result] ${args.action} finished. ${text}`),
        (err: unknown) =>
          report(
            `[PiFi action result] ${args.action} failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
      )
      // A report that cannot be delivered must not become an unhandled rejection.
      .catch((err: unknown) =>
        ctx.log.warn({ err: String(err), action: args.action }, "Ask PiFi action report failed"),
      );
  });
  const id =
    "taskId" in args
      ? args.taskId
      : "sessionId" in args
        ? args.sessionId
        : "scopeId" in args
          ? args.scopeId
          : null;
  const kind = args.action.startsWith("task.")
    ? "task"
    : args.action === "scope.sync"
      ? "scope"
      : "session";
  return { ok: true, action: args.action, entity: { kind, id }, status: "started" };
}
