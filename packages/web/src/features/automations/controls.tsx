import type { Automation, Occurrence, Task } from "@pifi/protocol";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router";
import { create } from "zustand";
import { ROUTES } from "../../app/routes";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { apiPatch, apiPost, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";

/* Small building blocks shared by the Automations list and editor. */

/** Failure count as icon + text; warning tone when > 0. */
export function FailureCount({ count }: { count: number }) {
  if (count > 0) {
    return (
      <span className="inline-flex items-center gap-1 text-sm text-warning">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        {count === 1 ? "1 failure" : `${count} failures`}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-sm text-muted">
      <CircleCheck aria-hidden className="size-4 shrink-0" />
      No failures
    </span>
  );
}

/** The Automations, Runs (batches) and Activity pages, as links styled as tabs. */
export function AutomationsTabs({ current }: { current: "list" | "batches" | "activity" }) {
  const tab = (id: "list" | "batches" | "activity", to: string, label: string) => (
    <Link
      to={to}
      aria-current={current === id ? "page" : undefined}
      className={cn(
        "tap inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium",
        current === id
          ? "border-accent text-text"
          : "border-transparent text-muted hover:text-text",
      )}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Automation pages" className="flex min-w-0 gap-1 border-b border-border">
      {tab("list", ROUTES.automations, "Automations")}
      {tab("batches", ROUTES.batches, "Runs")}
      {tab("activity", ROUTES.automationActivity, "Activity")}
    </nav>
  );
}

export const automationPath = (id: string, suffix = "") =>
  `/api/automations/${encodeURIComponent(id)}${suffix}`;

/* ------------------------------------------------------------------ */
/* Automations acknowledged over REST (create/patch responses, list    */
/* fallback) so views do not wait for the automation.updated event.    */
/* ------------------------------------------------------------------ */

interface LocalAutomations {
  byId: Record<string, Automation>;
  deleted: Record<string, true>;
  put(a: Automation): void;
  putMany(list: Automation[]): void;
  remove(id: string): void;
}

export const useLocalAutomations = create<LocalAutomations>()((set) => ({
  byId: {},
  deleted: {},
  put: (a) => set((s) => ({ byId: { ...s.byId, [a.id]: a } })),
  putMany: (list) =>
    set((s) => {
      const byId = { ...s.byId };
      for (const a of list) byId[a.id] = a;
      return { byId };
    }),
  remove: (id) =>
    set((s) => {
      const byId = { ...s.byId };
      delete byId[id];
      return { byId, deleted: { ...s.deleted, [id]: true } };
    }),
}));

function newer(a: Automation | undefined, b: Automation | undefined): Automation | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}

/** Store automations merged with REST acknowledgements (newest updatedAt wins). */
export function useMergedAutomations(): Record<string, Automation> {
  const store = useSyncStore((s) => s.automations);
  const local = useLocalAutomations((s) => s.byId);
  const deleted = useLocalAutomations((s) => s.deleted);
  return useMemo(() => {
    const out: Record<string, Automation> = {};
    for (const id of new Set([...Object.keys(store), ...Object.keys(local)])) {
      if (deleted[id]) continue;
      const a = newer(store[id], local[id]);
      if (a) out[id] = a;
    }
    return out;
  }, [store, local, deleted]);
}

export function useMergedAutomation(id: string | undefined): Automation | undefined {
  const fromStore = useSyncStore((s) => (id ? s.automations[id] : undefined));
  const fromLocal = useLocalAutomations((s) => (id ? s.byId[id] : undefined));
  const deleted = useLocalAutomations((s) => (id ? s.deleted[id] : undefined));
  return deleted ? undefined : newer(fromStore, fromLocal);
}

/** Enable/disable with no optimistic success: busy until the coordinator acknowledges. */
export function useToggleEnabled() {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const toggle = useCallback(async (a: Pick<Automation, "id" | "name">, enabled: boolean) => {
    setBusy((b) => ({ ...b, [a.id]: true }));
    try {
      const res = await apiPatch<Automation | undefined>(automationPath(a.id), { enabled });
      if (res && typeof res === "object" && "id" in res) useLocalAutomations.getState().put(res);
      toast.success(`${a.name} ${enabled ? "enabled" : "disabled"}`);
    } catch (e) {
      toast.error(`Could not ${enabled ? "enable" : "disable"} ${a.name}: ${errorMessage(e)}`);
    } finally {
      setBusy((b) => ({ ...b, [a.id]: false }));
    }
  }, []);
  return { busy, toggle };
}

/** What the coordinator records for a manual start of a coordinated automation's queue. */
export const BATCH_START_REASON = "Batch start requested";

type RunResponse = {
  occurrence?: Pick<Occurrence, "id" | "state" | "reason"> & Partial<Occurrence>;
  task?: Pick<Task, "id" | "title" | "state"> | null;
};

/**
 * The toast for a Run now response: a requested batch start, a check for work, a started task,
 * or what was recorded instead. Only a task in the response counts as started.
 */
export function runNowMessage(
  name: string,
  res: RunResponse | undefined,
): { tone: "success" | "error"; message: string } {
  const occ = res && typeof res === "object" ? res.occurrence : undefined;
  if (!occ) return { tone: "success", message: `${name}: run requested` };
  if (occ.state === "failed")
    return {
      tone: "error",
      message: `${name} could not run${occ.reason ? `: ${occ.reason}` : ""}`,
    };
  if (occ.state !== "fired")
    return {
      tone: "success",
      message: `${name}: occurrence recorded (${occ.state.replace(/_/g, " ")}${occ.reason ? `: ${occ.reason}` : ""})`,
    };
  if (occ.reason === BATCH_START_REASON)
    return { tone: "success", message: `${name}: ${BATCH_START_REASON}` };
  if (res?.task) return { tone: "success", message: `${name} started` };
  return { tone: "success", message: `${name}: Checking for work` };
}

/** Manual "Run now": busy until acknowledged; never reports success early. */
export function useRunNow(onDone?: () => void) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const run = useCallback(
    async (a: Pick<Automation, "id" | "name">) => {
      setBusy((b) => ({ ...b, [a.id]: true }));
      try {
        const res = await apiPost<RunResponse | undefined>(automationPath(a.id, "/run"));
        const { tone, message } = runNowMessage(a.name, res);
        if (tone === "error") toast.error(message);
        else toast.success(message);
        onDone?.();
      } catch (e) {
        toast.error(`Could not run ${a.name}: ${errorMessage(e)}`);
      } finally {
        setBusy((b) => ({ ...b, [a.id]: false }));
      }
    },
    [onDone],
  );
  return { busy, run };
}
