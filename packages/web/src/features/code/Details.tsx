import type { AdapterInfo, Run, Task } from "@pifi/protocol";
import {
  Bot,
  ChevronRight,
  CircleCheck,
  CircleDot,
  Copy,
  Cpu,
  Crosshair,
  Folder,
  FolderOpen,
  Gauge,
  GitBranch,
  GitCommitHorizontal,
  Hand,
  Server,
  Shield,
  Sparkles,
  Square,
  SquareKanban,
  SquareTerminal,
  UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";
import { Markdown } from "../../components/intent/Markdown";
import { Button, buttonClasses } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { IconButton } from "../../components/ui/IconButton";
import { ListRow, ListSection, ListSwitchRow } from "../../components/ui/List";
import type { MenuItem } from "../../components/ui/Menu";
import { Dialog } from "../../components/ui/Overlay";
import { Meter, PaneSection, PropRow } from "../../components/ui/PropertyGrid";
import { StatusChip } from "../../components/ui/StatusChip";
import { UnsupportedCapability } from "../../components/ui/states";
import { TextLink } from "../../components/ui/TextLink";
import { cn } from "../../lib/cn";
import { formatTime } from "../../lib/time";
import { useResource } from "../../lib/useResource";
import {
  useContributions,
  usePanels,
  useRunsForTask,
  useSyncStore,
  useTranscript,
} from "../../sync/store";
import { RunOrigin } from "../automations/RunOrigin";
import { IssuePreview } from "../discovery/IssuePreview";
import type { IssueLocator } from "../discovery/model";
import { HostActivityButton } from "../host-activity/HostActivity";
import { HostResources } from "../host-activity/HostResources";
import { shownIn } from "../scopes/where";
import { protectionLabel } from "../settings/policyLogic";
import { getSessionIssueWork } from "../workboard/api";
import { AdapterDiagnostics } from "./AdapterDiagnostics";
import { AdapterPanel } from "./AdapterPanel";
import { ControlChip } from "./ConversationHeader";
import { useCodeContext } from "./context";
import type { SessionContext } from "./hooks";
import { contextMeter, modelLabel, scopeNote, workspaceLabel } from "./model";
import { GitHubStatus } from "./PullRequest";
import { useSessionPlace } from "./place";
import { QuickActions } from "./QuickActions";
import type { SessionActions } from "./SessionActions";
import type { PullRequestState } from "./usePullRequest";

/** A path with the home directory as `~`. */
export function tildePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

export function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-2", className)}>
      <h3 className="text-xs font-semibold text-subtle">{title}</h3>
      {children}
    </section>
  );
}

/** Take over, Return to automation and Stop: only the controls that apply, each explained. */
export function ControlButtons({ ctx, actions }: { ctx: SessionContext; actions: SessionActions }) {
  const { canTakeover, canReturn, canStop } = actions;
  if (!canTakeover && !canReturn && !canStop) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ControlChip ctx={ctx} />
      <div className="flex flex-wrap gap-2">
        {canTakeover && (
          <Button
            icon={<Hand className="size-4" />}
            busy={actions.busy.takeover}
            onClick={actions.takeover}
          >
            Take over
          </Button>
        )}
        {canReturn && (
          <Button
            icon={<Bot className="size-4" />}
            busy={actions.busy.ret}
            onClick={actions.returnToAutomation}
          >
            Return to automation
          </Button>
        )}
        {canStop && (
          <Button
            variant={ctx.session.runtime === "waiting_input" ? "secondary" : "danger"}
            icon={<Square className="size-4" />}
            busy={actions.busy.stop}
            onClick={actions.requestStop}
          >
            Stop
          </Button>
        )}
      </div>
      {(canTakeover || canReturn) && (
        <p className="text-xs text-muted">
          {ctx.control === "automation"
            ? "Taking over pauses automatic continuations; Pi keeps running."
            : "You have control; returning lets automation continue."}
        </p>
      )}
    </div>
  );
}

function RunRow({ run }: { run: Run }) {
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-xl border border-border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Attempt {run.attempt}</span>
        <StatusChip kind="run" value={run.state} size="sm" />
        <span className="text-xs text-muted">
          {run.startedAt ? formatTime(run.startedAt) : formatTime(run.createdAt)}
        </span>
      </div>
      {run.outcome && <p className="text-xs break-words text-muted">{run.outcome.summary}</p>}
      <p className="text-xs text-muted">
        {run.usage.accounting === "available"
          ? [
              run.usage.tokens !== null ? `${run.usage.tokens.toLocaleString()} tokens` : null,
              run.usage.costUsd !== null ? `$${run.usage.costUsd.toFixed(2)}` : null,
            ]
              .filter(Boolean)
              .join(" · ") || "No usage reported"
          : (run.usage.note ?? "Token/cost accounting not reported")}
        {run.continuationsUsed > 0 && ` · ${run.continuationsUsed} continuations`}
      </p>
    </li>
  );
}

function Limits({ task, run }: { task: Task; run: Run | null }) {
  const c = run?.limits ?? task.policy.continuation;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border border-border bg-surface p-3 text-subhead">
      <dt className="text-muted">Continuation</dt>
      <dd>{c.enabled ? "Enabled" : "Off: stops after one turn"}</dd>
      {c.enabled && (
        <>
          <dt className="text-muted">Continuations</dt>
          <dd>
            {run ? `${run.continuationsUsed} of ` : "up to "}
            {c.maxContinuations}
          </dd>
          <dt className="text-muted">Time limit</dt>
          <dd>{c.maxElapsedMinutes} min</dd>
          <dt className="text-muted">Token limit</dt>
          <dd>{c.maxTokens?.toLocaleString() ?? "None"}</dd>
          <dt className="text-muted">Cost limit</dt>
          <dd>{c.maxCostUsd !== null ? `$${c.maxCostUsd}` : "None"}</dd>
        </>
      )}
      <dt className="text-muted">Checks</dt>
      <dd className="min-w-0 break-words">
        {task.policy.completion.checks === null
          ? "Project checks"
          : task.policy.completion.checks.length
            ? task.policy.completion.checks.join(", ")
            : "None"}
      </dd>
      <dt className="text-muted">Human review</dt>
      <dd>{task.policy.completion.requireHumanReview ? "Required" : "Not required"}</dd>
    </dl>
  );
}

/** Linked task: objective, criteria, dependencies, limits, run history and takeover controls. */
export function TaskSection({
  ctx,
  actions,
  showControls = true,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  /** Mobile Details shows the control buttons in their own section. */
  showControls?: boolean;
}) {
  const { task, run } = ctx;
  const runs = useRunsForTask(task?.id);
  const tasks = useSyncStore((s) => s.tasks);
  if (!task) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 flex-1 text-sm font-semibold break-words">{task.title}</h3>
          <StatusChip kind="task" value={task.state} size="sm" />
        </div>
        {task.blocked && <p className="text-sm text-warning">Blocked: {task.blocked.reason}</p>}
        <Link
          to={`/tasks/${encodeURIComponent(task.id)}`}
          className={buttonClasses("secondary", "sm", "self-start")}
        >
          <SquareKanban aria-hidden className="size-4" />
          Open task
        </Link>
        <RunOrigin task={task} sessionId={ctx.session.id} className="self-start" />
      </div>
      <Section title="Objective">
        {task.objective ? (
          <Markdown text={task.objective} variant="dense" />
        ) : (
          <p className="text-xs text-subtle">No objective written.</p>
        )}
      </Section>
      <Section title="Acceptance criteria">
        {task.acceptanceCriteria.length === 0 ? (
          <p className="text-xs text-subtle">None.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {task.acceptanceCriteria.map((c) => (
              <li key={c} className="flex items-start gap-2 text-sm">
                <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
                <span className="min-w-0 break-words">{c}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Dependencies">
        {task.dependencies.length === 0 ? (
          <p className="text-xs text-subtle">None.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {task.dependencies.map((id) => {
              const dep = tasks[id];
              return (
                <li key={id} className="flex min-w-0 items-center gap-2 text-sm">
                  {dep ? <StatusChip kind="task" value={dep.state} size="sm" /> : null}
                  <TextLink to={`/tasks/${encodeURIComponent(id)}`} size="sm" className="truncate">
                    {dep?.title ?? id}
                  </TextLink>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Section title="Limits">
        <Limits task={task} run={run} />
      </Section>
      {showControls && (
        <Section title="Control">
          <ControlButtons ctx={ctx} actions={actions} />
        </Section>
      )}
      <Section title="Run history">
        {runs.length === 0 ? (
          <p className="text-xs text-subtle">No runs yet.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {runs.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

const ADAPTER_STATUS = {
  active: { label: "Active", tone: "success" },
  disabled: { label: "Disabled", tone: "neutral" },
  error: { label: "Error", tone: "danger" },
} as const;

function AdapterRow({ a }: { a: AdapterInfo }) {
  const s = ADAPTER_STATUS[a.status];
  return (
    <li className="flex min-w-0 flex-col gap-0.5 rounded-xl border border-border bg-surface px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-mono text-sm">{a.id}</span>
        <span className="text-xs text-muted">v{a.version}</span>
        <span className="rounded-full border border-border px-1.5 text-xs text-muted">
          Tier: {a.tier}
        </span>
        <StatusChip
          kind="custom"
          size="sm"
          status={{
            label: s.label,
            tone: s.tone,
            icon: a.status === "active" ? CircleCheck : Square,
          }}
        />
      </div>
      <p className="text-xs break-words text-muted">
        For {a.target.extension} {a.target.versionRange}
        {a.target.testedVersions.length > 0 && ` (tested ${a.target.testedVersions.join(", ")})`}
      </p>
      {a.capabilities.length > 0 && (
        <p className="text-xs text-muted">Provides: {a.capabilities.join(", ")}</p>
      )}
      {a.detail && <p className="text-xs break-words text-warning">{a.detail}</p>}
    </li>
  );
}

/**
 * What a session's extensions add to Details: their panels as they are, and the adapter
 * diagnostics behind one line, loaded when it is opened (`open`: a link asked for them).
 */
export function ExtensionsDisclosure({
  ctx,
  open: asked = false,
}: {
  ctx: SessionContext;
  open?: boolean;
}) {
  // A panel with nothing to draw here (no portable content, and its custom renderer cannot load
  // because its adapter is not running) is not listed: an empty card only says "not available".
  const panels = usePanels(ctx.session.id).filter(
    (p) =>
      !p.contribution &&
      (!!p.node ||
        !!p.mobileFallback ||
        (!!p.webRenderer &&
          ctx.adapters.some(
            (a) => a.id === p.adapterId && a.status === "active" && a.webRenderer,
          ))),
  );
  const [open, setOpen] = useState(asked);
  useEffect(() => {
    if (asked) setOpen(true);
  }, [asked]);
  return (
    <>
      {panels.length > 0 && (
        <Section title="Panels">
          {panels.map((p) => (
            <AdapterPanel key={`${p.adapterId}:${p.slot}`} ctx={ctx} panel={p} allowFrame />
          ))}
        </Section>
      )}
      <details
        data-testid="extensions"
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        className="group min-w-0"
      >
        <summary className="tap flex cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-subtle [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-subtle transition-transform group-open:rotate-90"
          />
          Extensions
        </summary>
        {open && (
          <div className="mt-2">
            <ExtensionDiagnostics ctx={ctx} />
          </div>
        )}
      </details>
    </>
  );
}

/** Adapter compatibility and diagnostics. */
function ExtensionDiagnostics({ ctx }: { ctx: SessionContext }) {
  const caps = ctx.host?.capabilities;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AdapterDiagnostics ctx={ctx} />
      {!caps?.adapterDevelopment && (
        <Section title={`Host catalog on ${ctx.hostName} (not session runtime)`}>
          {ctx.adapters.length === 0 ? (
            <p className="text-xs text-subtle">No adapters reported by this host.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {ctx.adapters.map((a) => (
                <AdapterRow key={`${a.tier}:${a.id}`} a={a} />
              ))}
            </ul>
          )}
        </Section>
      )}
      {(caps?.unsupported.length || ctx.host?.piCompatible === false) && (
        <Section title="Runtime limitations">
          {ctx.host?.piCompatible === false && (
            <UnsupportedCapability
              capability="This Pi version"
              reason={`Pi ${ctx.host.piVersion ?? "(not found)"} on ${ctx.hostName} is outside the tested range.`}
            />
          )}
          {caps?.unsupported.map((u) => (
            <UnsupportedCapability key={u.capability} capability={u.capability} reason={u.reason} />
          ))}
        </Section>
      )}
      <TextLink to="/settings/diagnostics" size="sm">
        All diagnostics
      </TextLink>
    </div>
  );
}

function SessionIssueFact({
  ctx,
  tracked,
}: {
  ctx: SessionContext;
  tracked: ReturnType<typeof useSessionPlace>["issue"];
}) {
  const { session, workspace } = ctx;
  const [reading, setReading] = useState(false);
  const { data } = useResource(!tracked && session.projectId ? session.id : null, (signal) =>
    getSessionIssueWork(session.id, signal),
  );
  const work = data?.projectId === session.projectId ? data : null;
  const issue = tracked ?? work;
  if (!issue) return null;
  const locator: IssueLocator | null = tracked
    ? { kind: "tracked", id: tracked.id }
    : work
      ? { kind: "repository", projectId: work.projectId, number: work.number, nodeId: work.itemId }
      : null;
  return (
    <PropRow compact icon={CircleDot} label="Issue">
      <a href={issue.url} target="_blank" rel="noreferrer" className="hover:underline">
        #{issue.number} {issue.title}
      </a>
      <Button type="button" variant="ghost" size="sm" onClick={() => setReading(true)}>
        Read issue
      </Button>
      {reading && locator && (
        <Dialog open onClose={() => setReading(false)} title="Read issue">
          <IssuePreview
            locator={locator}
            issue={issue}
            branchName={workspace?.branch ?? issue.branch}
            sessionId={session.id}
          />
        </Dialog>
      )}
    </PropRow>
  );
}

function sessionIssueKey(ctx: SessionContext, trackedId: string | undefined) {
  const { session, workspace } = ctx;
  return JSON.stringify([
    session.id,
    session.projectId,
    workspace?.id,
    workspace?.branch,
    trackedId,
  ]);
}

/** Project, host, branch, model and context facts for a session. */
/** A small copy button beside a fact. */
function CopyFact({ text, label }: { text: string; label: string }) {
  return (
    <IconButton
      size="sm"
      label={label}
      className="-my-1 shrink-0"
      icon={<Copy className="size-3.5" />}
      onClick={() => void copyText(text, "Copied")}
    />
  );
}

export function SessionFacts({ ctx }: { ctx: SessionContext }) {
  const { session, workspace, host } = ctx;
  const { openInspector, mobile } = useCodeContext();
  const meter = contextMeter(session);
  const place = useSessionPlace(session);
  const note = scopeNote(place, session);
  const fullPath = workspace?.path ?? session.cwd;
  const hostsMap = useSyncStore((s) => s.hosts);
  const shown = shownIn(session, hostsMap);
  return (
    <dl className="flex min-w-0 flex-col">
      <PropRow compact icon={Folder} label="Project">
        {ctx.project?.name ?? "None"}
      </PropRow>
      <PropRow compact icon={GitBranch} label="Branch">
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate font-mono text-xs">
            {workspaceLabel(workspace, session.cwd)}
            {workspace?.baseBranch && (
              <span className="font-sans text-muted"> from {workspace.baseBranch}</span>
            )}
          </span>
          {workspace?.branch && <CopyFact text={workspace.branch} label="Copy branch name" />}
        </span>
      </PropRow>
      <PropRow compact icon={FolderOpen} label="Path">
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 truncate font-mono text-xs" title={fullPath}>
            {tildePath(fullPath)}
          </span>
          <CopyFact text={fullPath} label="Copy path" />
        </span>
      </PropRow>
      {workspace && (
        <PropRow compact icon={GitCommitHorizontal} label="Git">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span>
              {workspace.git.dirty
                ? `${workspace.git.changedFiles} changed file${workspace.git.changedFiles === 1 ? "" : "s"}`
                : "Clean"}
              {workspace.git.ahead > 0 && ` · ${workspace.git.ahead} ahead`}
              {workspace.git.behind > 0 && ` · ${workspace.git.behind} behind`}
            </span>
            {openInspector && !mobile && (
              <span className="flex gap-2 text-xs">
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => openInspector("changes")}
                >
                  Changes
                </button>
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => openInspector("history")}
                >
                  History
                </button>
              </span>
            )}
          </span>
        </PropRow>
      )}
      <SessionIssueFact
        key={sessionIssueKey(ctx, place.issue?.id)}
        tracked={place.issue}
        ctx={ctx}
      />
      {note && (
        <PropRow compact icon={Crosshair} label="Scope">
          {note.label}. {note.title}
        </PropRow>
      )}
      <PropRow compact icon={Server} label="Host">
        {ctx.hostName}
        {ctx.link !== "connected" && ` (${ctx.link})`}
        {host?.piVersion && ` · Pi ${host.piVersion}`}
        {ctx.link === "connected" && (
          <>
            {" "}
            ·{" "}
            <HostActivityButton
              hostId={session.hostId}
              nativeSessionId={session.nativeHandle?.sessionId}
            />
          </>
        )}
      </PropRow>
      {ctx.link === "connected" && (
        <PropRow compact icon={Cpu} label="Machine">
          <HostResources hostId={session.hostId} compact />
        </PropRow>
      )}
      {shown.length > 0 && (
        <PropRow compact icon={SquareTerminal} label="Viewed in">
          {shown.join(", ")}
        </PropRow>
      )}
      {session.model && (
        <PropRow compact icon={Sparkles} label="Model">
          <span title={`${session.model.provider}/${session.model.id}`}>
            {modelLabel(session.model)}
            {session.thinking && ` · ${session.thinking}`}
          </span>
        </PropRow>
      )}
      {meter && (
        <PropRow compact icon={Gauge} label="Context">
          <span className="flex min-w-0 flex-col gap-1">
            <Meter percent={meter.percent ?? 0} tone={meter.tone} label="Context used" />
            <span className="text-xs text-muted">{`${meter.label} · ${meter.detail}`}</span>
          </span>
        </PropRow>
      )}
      <PropRow compact icon={UserRound} label="Profile">
        {session.profileSnapshot.name}
      </PropRow>
      <PropRow compact icon={ctx.control === "none" ? Hand : Bot} label="Control">
        {ctx.control === "none" ? "Manual session" : <ControlChip ctx={ctx} />}
      </PropRow>
      <PropRow compact icon={Shield} label="Policies">
        {protectionLabel(session)}
      </PropRow>
    </dl>
  );
}

/** Mobile Details: facts, control, task, subagents, extensions. */
export function MobileDetails({
  ctx,
  actions,
  github,
  options = [],
  onInfo,
}: {
  ctx: SessionContext;
  actions: SessionActions;
  github: PullRequestState;
  /** The session's switches (primary, pins, cache warning), from its menu. */
  options?: MenuItem[];
  onInfo?: () => void;
}) {
  const { openInspector } = useCodeContext();
  const transcript = useTranscript(ctx.session.id);
  const subagents = transcript.items.filter((i) => i.kind === "subagent");
  const sessionPanels = useContributions(ctx.session.id).filter(
    (panel) => panel.contribution?.placement === "session.panel",
  );
  return (
    <div className="flex min-w-0 flex-col pb-6">
      <h2 className="pifi-group-title pt-2">Session</h2>
      <div className="pifi-group">
        <SessionFacts ctx={ctx} />
      </div>
      {options.length > 0 && (
        <ListSection title="Options">
          {options.map((o) => (
            <ListSwitchRow
              key={o.id}
              label={o.label}
              checked={!!o.checked}
              disabled={o.disabled}
              onChange={() => o.onSelect()}
            />
          ))}
        </ListSection>
      )}
      <ListSection title="Actions">
        {onInfo && <ListRow tone="accent" title="Session info" onPress={onInfo} />}
        {actions.canTakeover && (
          <ListRow tone="accent" title="Take over" onPress={actions.takeover} />
        )}
        {actions.canReturn && (
          <ListRow
            tone="accent"
            title="Return to automation"
            onPress={actions.returnToAutomation}
          />
        )}
        {actions.canStop && <ListRow tone="danger" title="Stop" onPress={actions.requestStop} />}
      </ListSection>
      {(actions.canTakeover || actions.canReturn) && (
        <p className="px-title pt-1.5 text-footnote text-muted">
          {ctx.control === "automation"
            ? "Taking over pauses automatic continuations; Pi keeps running."
            : "You have control; returning lets automation continue."}
        </p>
      )}
      <div className="flex min-w-0 flex-col px-screen pt-4 [&>section:first-child]:pt-1">
        <GitHubStatus ctx={ctx} state={github} onOpen={() => openInspector?.("pr")} />
        {ctx.task && (
          <PaneSection title="Task">
            <TaskSection ctx={ctx} actions={actions} showControls={false} />
          </PaneSection>
        )}
        <QuickActions ctx={ctx} />
        {subagents.length > 0 && (
          <PaneSection title="Subagents">
            <ul className="flex flex-col divide-y divide-border">
              {subagents.map((s) =>
                s.kind === "subagent" ? (
                  <li
                    key={s.id}
                    className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-sm"
                  >
                    <span className="min-w-0 truncate">{s.data.label}</span>
                    <span className="text-xs text-muted">{s.data.status}</span>
                    {s.data.linkedSessionId && (
                      <TextLink to={`/code/${encodeURIComponent(s.data.linkedSessionId)}`}>
                        Open (view only)
                      </TextLink>
                    )}
                  </li>
                ) : null,
              )}
            </ul>
          </PaneSection>
        )}
        {sessionPanels.length > 0 && (
          <PaneSection title="Session panels">
            <div className="flex flex-col gap-3">
              {sessionPanels.map((panel) => (
                <AdapterPanel
                  key={`${panel.adapterId}:${panel.slot}`}
                  ctx={ctx}
                  panel={panel}
                  allowFrame={false}
                />
              ))}
            </div>
          </PaneSection>
        )}
        <div className="pt-4">
          <ExtensionsDisclosure ctx={ctx} />
        </div>
      </div>
    </div>
  );
}
