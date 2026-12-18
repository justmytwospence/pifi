import { PiFiError, type Run, type Session } from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { getService } from "../services.js";
import { putTaskState, raiseFailed, saveRun } from "../tasks/common.js";
import { isRunAutomationCommand } from "../tasks/runs.js";
import { isTerminalTask, TERMINAL_RUN_STATES } from "../tasks/state.js";
import { requireWorkProject } from "../work-projects.js";
import { LIVE_RUNTIMES, requireUsableHost, startOnHost } from "./service.js";
import { SUBAGENT_READ_ONLY } from "./subagents.js";

/** Session control: take over, return to automation, stop and resume. */

/**
 * Resume a stopped session with `--session <file>`; refuses without a native handle, for a live
 * session, a read-only one, a project you cannot work on and a host that cannot run it. On failure
 * the session returns to the runtime it had, with the error as its detail.
 */
export async function resumeSession(ctx: CoordinatorContext, s: Session): Promise<void> {
  if (!s.nativeHandle) {
    throw new PiFiError(
      "native_session_missing",
      "This session has no native Pi session to resume",
    );
  }
  if (LIVE_RUNTIMES.includes(s.runtime)) {
    throw new PiFiError("conflict", `Session is already ${s.runtime}`);
  }
  if (s.readOnly) throw new PiFiError("forbidden", SUBAGENT_READ_ONLY);
  if (s.projectId) requireWorkProject(ctx, s.projectId);
  requireUsableHost(ctx, s.hostId);
  const prev = s.runtime;
  const starting = ctx.store.putSession({ ...s, runtime: "starting", runtimeDetail: null });
  const run = ctx.store.runForSession(s);
  try {
    await startOnHost(ctx, starting, {
      initialPrompt: null,
      nativeHandle: s.nativeHandle,
      controlRevision: run?.controlRevision ?? 1,
      controlMode: run?.controlMode ?? "human",
    });
  } catch (err) {
    if (err instanceof PiFiError && err.code === "timeout") throw err;
    ctx.store.tx(() => {
      const cur = ctx.store.sessions.require(s.id);
      if (cur.runtime === "starting") {
        ctx.store.putSession({
          ...cur,
          runtime: prev,
          runtimeDetail: err instanceof Error ? err.message : String(err),
        });
      }
    });
    throw err;
  }
}

function requireRun(ctx: CoordinatorContext, session: Session): Run {
  const run = ctx.store.runForSession(session);
  if (!run) {
    throw new PiFiError("invalid_request", "This session is not controlled by an automation run");
  }
  return run;
}

async function setControl(
  ctx: CoordinatorContext,
  sessionId: string,
  mode: "automation" | "human",
): Promise<{ session: Session; run: Run }> {
  const { session, run } = ctx.store.tx(() => {
    const session = ctx.store.sessions.require(sessionId);
    const run = requireRun(ctx, session);
    const now = ctx.store.nowIso();
    const task = ctx.store.tasks.get(run.taskId);
    const resumingPolicyPause =
      mode === "automation" &&
      run.state === "interrupted" &&
      run.controlMode === "human" &&
      !run.endedAt &&
      task?.currentRunId === run.id &&
      !isTerminalTask(task.state) &&
      run.outcome?.kind === "blocked";
    if (resumingPolicyPause) putTaskState(ctx, task, task.state, { blocked: null });
    const updated = ctx.store.putRun(
      {
        ...run,
        controlMode: mode,
        controlRevision: run.controlRevision + 1,
        updatedAt: now,
        ...(resumingPolicyPause ? { state: "running" as const, outcome: null } : {}),
      },
      session.projectId ?? undefined,
    );
    return { session, run: updated };
  });
  await propagateControl(ctx, session, run, mode, "Withdrawn: a person took over");
  return { session, run };
}

/** Propagate only after committing the control revision; never abort the live turn. */
async function propagateControl(
  ctx: CoordinatorContext,
  session: Session | undefined,
  run: Run,
  mode: "automation" | "human",
  reason: string,
): Promise<void> {
  if (mode === "human") {
    getService(ctx, "dispatcher")?.onTakeover(run.id);
    // A host that is away must not run this run's automated follow-ups when it is back.
    if (run.hostId)
      ctx.hostHub.withdrawMatching(run.hostId, (id) => isRunAutomationCommand(run.id, id), reason);
  }
  if (session && ctx.hostHub.isConnected(session.hostId)) {
    try {
      await ctx.hostHub.request(session.hostId, {
        type: "session.setControl",
        sessionId: session.id,
        controlRevision: run.controlRevision,
        mode,
      });
    } catch (err) {
      // The revision is already recorded; the host learns it on the next automated command
      // (which it rejects as stale_control). Report but do not undo the takeover.
      ctx.log.warn({ err, sessionId: session.id }, "session.setControl failed");
    }
  }
}

/**
 * Pause invalidated automation for policy review, joining the caller's synchronous transaction.
 * Propagation is registered after commit so tombstones/control changes become durable together.
 * A newer takeover, completed task or replaced run must never be regressed by a late failure.
 */
export function pauseRunForPolicy(
  ctx: CoordinatorContext,
  runId: string,
  reason: string,
): Promise<Run> {
  let propagation = Promise.resolve();
  const run = ctx.store.tx(() => {
    const run = ctx.store.runs.require(runId);
    const task = ctx.store.tasks.get(run.taskId);
    if (
      run.controlMode !== "automation" ||
      TERMINAL_RUN_STATES.includes(run.state) ||
      task?.currentRunId !== run.id ||
      isTerminalTask(task.state)
    )
      return run;
    const paused = saveRun(ctx, run, {
      controlMode: "human",
      controlRevision: run.controlRevision + 1,
      state: "interrupted",
      outcome: { kind: "blocked", summary: reason },
    });
    const blocked = putTaskState(ctx, task, task.state, { blocked: { reason } });
    raiseFailed(ctx, blocked, reason);
    const session = run.sessionId ? ctx.store.sessions.get(run.sessionId) : undefined;
    propagation = new Promise<void>((resolve) => {
      ctx.store.afterCommit(() => {
        void propagateControl(
          ctx,
          session?.runId === run.id ? session : undefined,
          paused,
          "human",
          reason,
        ).then(resolve, (err) => {
          ctx.log.warn({ err, runId }, "policy pause propagation failed");
          resolve();
        });
      });
    });
    return paused;
  });
  return propagation.then(() => run);
}

/**
 * Human takes control: `controlRevision++`, `controlMode = human`. Continuations, infra retries
 * and successor dispatch all check `controlMode` before acting, and the host rejects automated
 * commands carrying an older revision (`stale_control`).
 */
export function takeover(ctx: CoordinatorContext, sessionId: string) {
  return setControl(ctx, sessionId, "human");
}

/**
 * Take over a run that may not have a live session yet (queued retry, launch in flight): bumps
 * the revision and sets human control; tells the host when a session exists.
 */
export async function takeoverRun(ctx: CoordinatorContext, runId: string): Promise<Run> {
  const run = ctx.store.runs.require(runId);
  if (run.sessionId && ctx.store.sessions.get(run.sessionId)?.runId === run.id) {
    return (await takeover(ctx, run.sessionId)).run;
  }
  const updated = ctx.store.tx(() => {
    const cur = ctx.store.runs.require(runId);
    const task = ctx.store.tasks.get(cur.taskId);
    return ctx.store.putRun(
      {
        ...cur,
        controlMode: "human",
        controlRevision: cur.controlRevision + 1,
        updatedAt: ctx.store.nowIso(),
      },
      task?.projectId,
    );
  });
  getService(ctx, "dispatcher")?.onTakeover(updated.id);
  return updated;
}

/**
 * Return control to automation: `controlRevision++`, `controlMode = automation`. When the
 * session is idle the run is re-evaluated right away (markers, continuation, checks).
 */
export async function returnToAutomation(ctx: CoordinatorContext, sessionId: string) {
  const result = await setControl(ctx, sessionId, "automation");
  const session = ctx.store.sessions.require(sessionId);
  if (session.runtime === "idle") {
    const runs = getService(ctx, "runs");
    void runs
      ?.onSessionSettled({
        session,
        aborted: false,
        lastAssistantText: session.lastAssistantText,
      })
      .catch((err) => ctx.log.error({ err, sessionId }, "re-evaluation failed"));
  }
  getService(ctx, "dispatcher")?.schedule();
  return result;
}

/**
 * Stop aborts current execution (`session.abort {clearQueue: true}`). For a session under a run,
 * the run becomes `interrupted` and the task `blocked {reason: "Stopped by user"}`; automation
 * policy is unchanged.
 */
export async function stopSession(ctx: CoordinatorContext, sessionId: string): Promise<Session> {
  const session = ctx.store.sessions.require(sessionId);
  const pre = ctx.store.runForSession(session);
  if (pre && (pre.state === "dispatching" || pre.state === "uncertain")) {
    throw new PiFiError(
      "conflict",
      "The launch is not confirmed yet; wait for the host or pause automation instead",
    );
  }
  const release = pre ? getService(ctx, "runs")?.beginStop(pre.id) : undefined;
  try {
    await ctx.hostHub.request(session.hostId, {
      type: "session.abort",
      sessionId,
      clearQueue: true,
    });
    // Re-read inside the transaction: the abort was awaited, and only the run that was current
    // when Stop was pressed is interrupted (never a newer attempt, never a finished run).
    ctx.store.tx(() => {
      const cur = ctx.store.sessions.require(sessionId);
      const run = pre ? ctx.store.runs.get(pre.id) : ctx.store.runForSession(cur);
      if (!run || TERMINAL_RUN_STATES.includes(run.state)) return;
      const now = ctx.store.nowIso();
      ctx.store.putRun(
        { ...run, state: "interrupted", updatedAt: now },
        cur.projectId ?? undefined,
      );
      const task = ctx.store.tasks.get(run.taskId);
      if (task && task.currentRunId === run.id) {
        ctx.store.putTask({
          ...task,
          blocked: { reason: "Stopped by user" },
          updatedAt: now,
          lastActivityAt: now,
        });
      }
    });
  } finally {
    release?.();
  }
  return ctx.store.sessions.require(sessionId);
}

/**
 * Archive. Stops an idle Pi process first; refuses while running, and refuses while the host is
 * offline if its Pi process may still be live (nothing could stop it or confirm it is gone).
 */
export async function archiveSession(ctx: CoordinatorContext, sessionId: string): Promise<Session> {
  const s = ctx.store.sessions.require(sessionId);
  if (LIVE_RUNTIMES.includes(s.runtime) && !ctx.hostHub.isConnected(s.hostId)) {
    const name = ctx.store.hosts.get(s.hostId)?.name ?? s.hostId;
    throw new PiFiError(
      "host_unreachable",
      `Host ${name} is offline and this session's Pi process may still be running; archive it once the host reconnects`,
      { hostId: s.hostId },
    );
  }
  if (s.runtime === "running" || s.runtime === "waiting_input") {
    throw new PiFiError("conflict", "Stop the session before archiving it");
  }
  // An archived session is not woken again: the host forgets how a terminal-started one was
  // launched (its arguments, directory and environment).
  const forgetLaunch = s.launch === "terminal" ? { forgetLaunch: true } : {};
  if ((s.runtime === "idle" || s.runtime === "starting") && ctx.hostHub.isConnected(s.hostId)) {
    try {
      await ctx.hostHub.request(s.hostId, {
        type: "session.stop",
        sessionId: s.id,
        ...forgetLaunch,
      });
    } catch (err) {
      // Still being created (worktree, fork): an older host does not know it yet. Archiving it
      // is what stops it: its start sees the archive and does not go ahead.
      if (!(s.runtime === "starting" && err instanceof PiFiError && err.code === "not_found"))
        throw err;
    }
  } else if (s.launch === "terminal" && ctx.hostHub.isConnected(s.hostId)) {
    // Already stopped (slept, quit): only the launch record goes. Best effort: the host's sweep
    // removes records unused for 30 days.
    try {
      await ctx.hostHub.request(s.hostId, {
        type: "session.stop",
        sessionId: s.id,
        forgetLaunch: true,
      });
    } catch (err) {
      ctx.log.debug({ err, sessionId: s.id }, "could not forget a launch record");
    }
  }
  return ctx.store.tx(() => {
    const cur = ctx.store.sessions.require(s.id);
    return ctx.store.putSession({ ...cur, archivedAt: cur.archivedAt ?? ctx.store.nowIso() });
  });
}

/**
 * Does nothing since 0.47: older client daemons called it when a view closed, and it stopped and
 * archived sessions. It remains so those clients get an answer; closing a view never ends a session.
 */
export function releaseSession(ctx: CoordinatorContext, sessionId: string): Session {
  return ctx.store.sessions.require(sessionId);
}
