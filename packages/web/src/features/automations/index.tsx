import {
  type Automation,
  type AutomationsSettings,
  AutomationView,
  automationWork,
  type Host,
  type Project,
  type Task,
  usesItems,
} from "@pifi/protocol";
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  FilePlus,
  Hand,
  Link2,
  type LucideIcon,
  Play,
  Plus,
  Webhook,
  WifiOff,
  Workflow,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link, type NavigateFunction, useNavigate } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Menu, type MenuProps } from "../../components/ui/Menu";
import { Screen } from "../../components/ui/Screen";
import { Select } from "../../components/ui/Select";
import { Switch } from "../../components/ui/Switch";
import {
  EmptyState,
  ErrorState,
  FatalError,
  LastKnownNote,
  LoadingState,
} from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { apiGet, apiPut, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { ManagedNote } from "../config/ManagedNote";
import { useLockedReason } from "../config/useConfigStatus";
import {
  AutomationsTabs,
  FailureCount,
  useLocalAutomations,
  useMergedAutomations,
  useRunNow,
  useToggleEnabled,
} from "./controls";
import {
  describeTrigger,
  formatAbsolute,
  modeLabel,
  PRESET_LABELS,
  PRESETS,
  RUN_BATCH_HELP,
  RUN_BATCH_LABEL,
  startsBatch,
  type TriggerKind,
} from "./describe";

const NEW_PATH = "/automations/new";
const editPath = (id: string) => `/automations/${encodeURIComponent(id)}`;

const TRIGGER_ICONS: Record<TriggerKind, LucideIcon> = {
  manual: Hand,
  once: Clock,
  cron: CalendarClock,
  webhook: Webhook,
  dependency: Link2,
};

type FetchState =
  | { status: "idle" | "loading" | "done" }
  | { status: "error"; error: unknown }
  | { status: "fatal"; error: unknown };

/** Automations list (spec 15): enabled state, trigger, next occurrence, last outcome, failures. */
export default function AutomationsView() {
  const hydrated = useSyncStore((s) => s.hydrated);
  const automations = useMergedAutomations();
  const projects = useSyncStore((s) => s.projects);
  const hosts = useSyncStore((s) => s.hosts);
  const tasks = useSyncStore((s) => s.tasks);
  const bp = useBreakpoint();
  const [fetchState, setFetchState] = useState<FetchState>({ status: "idle" });

  // REST fallback while the sync snapshot has not arrived (and for retry after a failure).
  const load = useCallback(async () => {
    setFetchState({ status: "loading" });
    try {
      const res = await apiGet<unknown>("/api/automations");
      const list = Array.isArray(res)
        ? res
        : res && typeof res === "object" && Array.isArray((res as { items?: unknown }).items)
          ? (res as { items: unknown[] }).items
          : null;
      const parsed = list ? AutomationView.array().safeParse(list) : null;
      if (!parsed?.success) {
        setFetchState({
          status: "fatal",
          error: new Error("The coordinator returned automations in an unexpected format."),
        });
        return;
      }
      useLocalAutomations.getState().putMany(parsed.data);
      setFetchState({ status: "done" });
    } catch (e) {
      setFetchState({ status: "error", error: e });
    }
  }, []);

  useEffect(() => {
    if (!hydrated) void load();
  }, [hydrated, load]);

  const rows = useMemo(
    () => Object.values(automations).sort((a, b) => a.name.localeCompare(b.name)),
    [automations],
  );

  const haveData = hydrated || fetchState.status === "done";

  let body: ReactNode;
  if (!haveData) {
    if (fetchState.status === "fatal") body = <FatalError error={fetchState.error} />;
    else if (fetchState.status === "error")
      body = (
        <ErrorState
          title="Could not load automations"
          error={fetchState.error}
          onRetry={() => void load()}
        />
      );
    else body = <LoadingState label="Loading automations…" />;
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<Workflow className="size-8" />}
        title="No automations yet"
        description="Automations create tasks on a schedule, from a webhook, or when another task is done."
        action={{ label: "Create an automation", to: NEW_PATH, icon: <Plus className="size-4" /> }}
      />
    );
  } else {
    body = (
      <AutomationRows
        automations={rows}
        projects={projects}
        hosts={hosts}
        tasks={tasks}
        table={bp === "desktop"}
      />
    );
  }

  const navigate = useNavigate();
  const phone = bp === "mobile";
  return (
    <Screen
      title="Automations"
      description="Scheduled, webhook and dependency automations. Routine successes stay in each automation's history."
      subheader={
        <div className="px-screen pb-1 md:px-0 md:pt-4 md:pb-0">
          <AutomationsTabs current="list" />
        </div>
      }
      primaryAction={
        phone
          ? {
              label: "New automation",
              icon: <Plus />,
              symbol: "plus",
              menu: newAutomationItems(navigate),
            }
          : null
      }
      actions={phone ? [] : [{ id: "new", label: "New automation", node: <NewAutomationMenu /> }]}
    >
      <div className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6">
        <LastKnownNote
          subject="automations"
          consequence="Changes are sent once the coordinator is reachable again."
        />
        {body}
        {haveData && <ItemsAtOnce />}
      </div>
    </Screen>
  );
}

function newAutomationItems(navigate: NavigateFunction): MenuProps["items"] {
  const go = (path: string) => () => navigate(path, { state: BACK_STATE });
  return [
    {
      id: "blank",
      label: "Blank automation",
      icon: <FilePlus className="size-4" />,
      onSelect: go(NEW_PATH),
    },
    "separator",
    ...PRESETS.map((p) => ({
      id: p,
      label: PRESET_LABELS[p],
      icon: <CircleDot className="size-4" />,
      onSelect: go(`${NEW_PATH}?preset=${p}`),
    })),
  ];
}

/** "New automation": a blank editor, or one prefilled from a preset. */
function NewAutomationMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      label="New automation"
      items={newAutomationItems(navigate)}
      trigger={(p) => (
        <Button {...p} variant="primary" icon={<Plus className="size-4" />}>
          New automation
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      )}
    />
  );
}

const MAX_ITEMS_AT_ONCE = 16;

/** The server-wide cap on automation items running at once; hidden when the coordinator lacks it. */
function ItemsAtOnce() {
  const id = useId();
  const [value, setValue] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useLockedReason("settings", "automations", "maxConcurrent");
  useEffect(() => {
    let live = true;
    apiGet<AutomationsSettings>("/api/settings/automations").then(
      (s) => {
        if (live && typeof s?.maxConcurrent === "number") setValue(s.maxConcurrent);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  if (value === null) return null;
  const save = async (next: number) => {
    const previous = value;
    setValue(next);
    setBusy(true);
    try {
      const s = await apiPut<AutomationsSettings>("/api/settings/automations", {
        maxConcurrent: next,
      });
      if (typeof s?.maxConcurrent === "number") setValue(s.maxConcurrent);
    } catch (e) {
      setValue(previous);
      toast.error(`Could not save the limit: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <footer className="flex flex-wrap items-center gap-2 text-sm text-muted">
      <label htmlFor={id}>At most</label>
      <Select
        id={id}
        width="auto"
        value={String(value)}
        disabled={busy || !!locked}
        title={locked ?? undefined}
        onChange={(e) => void save(Number(e.target.value))}
        data-testid="automation-items-at-once"
      >
        {Array.from({ length: MAX_ITEMS_AT_ONCE }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </Select>
      <span>automation items run at once</span>
      {locked && <ManagedNote reason={locked} kind="settings" id="automations" />}
    </footer>
  );
}

const TABLE_COLS =
  "grid grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_5.5rem_minmax(0,1.2fr)_minmax(0,1.4fr)_7.5rem_7rem_auto] items-center gap-3";

function AutomationRows({
  automations,
  projects,
  hosts,
  tasks,
  table,
}: {
  automations: Automation[];
  projects: Record<string, Project>;
  hosts: Record<string, Host>;
  tasks: Record<string, Task>;
  table: boolean;
}) {
  const { busy: toggling, toggle } = useToggleEnabled();
  const { busy: running, run } = useRunNow();
  const taskTitle = useCallback((id: string) => tasks[id]?.title, [tasks]);

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface">
      {table && (
        <div
          aria-hidden
          className={cn(
            TABLE_COLS,
            "border-b border-border bg-surface-2 px-4 py-2 text-xs font-medium text-muted",
          )}
        >
          <span>Automation</span>
          <span>Project</span>
          <span>Mode</span>
          <span>Next occurrence</span>
          <span>Last outcome</span>
          <span>Failures</span>
          <span>Enabled</span>
          <span className="sr-only">Actions</span>
        </div>
      )}
      <ul
        data-testid="automations-list"
        aria-label="Automations"
        tabIndex={-1}
        data-keyboard-scope
        data-keyboard-default
        className="divide-y divide-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {automations.map((a) => {
          const project = projects[a.projectId];
          const hostId = a.hostId ?? project?.defaultHostId ?? null;
          const host = hostId ? hosts[hostId] : undefined;
          const props: RowProps = {
            automation: a,
            projectName: project?.name ?? "Unknown project",
            host,
            trigger: describeTrigger(a.trigger, { taskTitle }),
            toggling: !!toggling[a.id],
            running: !!running[a.id],
            onToggle: (next) => void toggle(a, next),
            onRun: () => void run(a),
          };
          return (
            <li key={a.id} data-testid="automation-row" data-automation-id={a.id}>
              {table ? <TableRow {...props} /> : <CardRow {...props} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface RowProps {
  automation: Automation;
  projectName: string;
  host: Host | undefined;
  trigger: string;
  toggling: boolean;
  running: boolean;
  onToggle: (next: boolean) => void;
  onRun: () => void;
}

function TriggerText({ automation, trigger }: { automation: Automation; trigger: string }) {
  const Icon = TRIGGER_ICONS[automation.trigger.kind];
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-sm text-muted">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{trigger}</span>
    </span>
  );
}

function NextOccurrence({ automation }: { automation: Automation }) {
  if (!automation.enabled) return <span className="text-sm text-muted">Disabled</span>;
  const watched = automationWork(automation).sources.find((s) => s.kind !== "template");
  if (watched)
    return <span className="text-sm text-muted">Checks every {watched.pollMinutes} min</span>;
  if (!automation.nextAt) {
    const k = automation.trigger.kind;
    const text =
      k === "manual"
        ? "On demand"
        : k === "webhook"
          ? "On webhook"
          : k === "dependency"
            ? "When the task is done"
            : "None scheduled";
    return <span className="text-sm text-muted">{text}</span>;
  }
  return (
    <span className="flex min-w-0 flex-col text-sm">
      <span>{formatRelative(automation.nextAt)}</span>
      <time dateTime={automation.nextAt} className="text-xs text-muted">
        {formatAbsolute(automation.nextAt)}
      </time>
    </span>
  );
}

/** The mode column: "Items" for an automation that works through items. */
function rowMode(a: Automation): string {
  return usesItems(a) ? "Items" : modeLabel(a.mode);
}

function HostWarning({ host }: { host: Host | undefined }) {
  if (!host || host.connectivity === "connected") return null;
  return (
    <span className="flex items-center gap-1 text-xs text-danger">
      <WifiOff aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        Host {host.name} {host.connectivity === "reconnecting" ? "reconnecting" : "unreachable"}
      </span>
    </span>
  );
}

function RunButton({
  running,
  onRun,
  name,
  batch,
}: {
  running: boolean;
  onRun: () => void;
  name: string;
  /** Run now starts the automation's queued batch. */
  batch?: boolean;
}) {
  return (
    <Button
      size="sm"
      busy={running}
      icon={<Play className="size-3.5" />}
      onClick={onRun}
      aria-label={batch ? `Run ${name} batch now` : `Run ${name} now`}
      description={batch ? RUN_BATCH_HELP : undefined}
    >
      {batch ? RUN_BATCH_LABEL : "Run now"}
    </Button>
  );
}

function TableRow(p: RowProps) {
  const a = p.automation;
  const locked = useLockedReason("automation", a.id);
  return (
    <div className={cn(TABLE_COLS, "px-4 py-3")}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <Link
          to={editPath(a.id)}
          state={BACK_STATE}
          data-keyboard-item
          className="truncate font-medium text-text hover:underline focus-visible:underline"
        >
          {a.name}
        </Link>
        <TriggerText automation={a} trigger={p.trigger} />
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="sr-only">Project: </span>
        <span className="truncate text-sm">{p.projectName}</span>
        <HostWarning host={p.host} />
      </div>
      <span className="text-sm">
        <span className="sr-only">Mode: </span>
        {rowMode(a)}
      </span>
      <div className="min-w-0">
        <span className="sr-only">Next occurrence: </span>
        <NextOccurrence automation={a} />
      </div>
      <div className="min-w-0 text-sm break-words">
        <span className="sr-only">Last outcome: </span>
        {a.lastOutcome ?? <span className="text-muted">No runs yet</span>}
      </div>
      <FailureCount count={a.failureCount} />
      <Switch
        checked={a.enabled}
        onChange={p.onToggle}
        busy={p.toggling}
        disabled={!!locked}
        label={`Enable ${a.name}`}
        onText="Enabled"
        offText="Disabled"
      />
      <div className="flex items-center gap-1">
        <RunButton running={p.running} onRun={p.onRun} name={a.name} batch={startsBatch(a)} />
        <Link
          to={editPath(a.id)}
          state={BACK_STATE}
          aria-label={`Edit ${a.name}`}
          title="Edit"
          className="tap inline-flex size-9 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
        >
          <ChevronRight aria-hidden className="size-4" />
        </Link>
      </div>
    </div>
  );
}

function CardRow(p: RowProps) {
  const a = p.automation;
  const locked = useLockedReason("automation", a.id);
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-3">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            to={editPath(a.id)}
            state={BACK_STATE}
            data-keyboard-item
            className="font-medium break-words text-text hover:underline focus-visible:underline"
          >
            {a.name}
          </Link>
          <TriggerText automation={a} trigger={p.trigger} />
        </div>
        <Switch
          checked={a.enabled}
          onChange={p.onToggle}
          busy={p.toggling}
          disabled={!!locked}
          label={`Enable ${a.name}`}
          onText="Enabled"
          offText="Disabled"
        />
      </div>
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Project</dt>
        <dd className="flex min-w-0 flex-col break-words">
          {p.projectName}
          <HostWarning host={p.host} />
        </dd>
        <dt className="text-muted">Mode</dt>
        <dd>{rowMode(a)}</dd>
        <dt className="text-muted">Next</dt>
        <dd className="min-w-0">
          <NextOccurrence automation={a} />
        </dd>
        <dt className="text-muted">Last outcome</dt>
        <dd className="min-w-0 break-words">
          {a.lastOutcome ?? <span className="text-muted">No runs yet</span>}
        </dd>
        <dt className="text-muted">Failures</dt>
        <dd>
          <FailureCount count={a.failureCount} />
        </dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        <RunButton running={p.running} onRun={p.onRun} name={a.name} batch={startsBatch(a)} />
        <Link to={editPath(a.id)} state={BACK_STATE} className={buttonClasses("ghost", "sm")}>
          Edit
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      </div>
    </div>
  );
}
