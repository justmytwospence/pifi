import type { AutomationActivity } from "@pifi/protocol";
import { Plus, Workflow } from "lucide-react";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useBreakpoint } from "../../app/useBreakpoint";
import { Screen } from "../../components/ui/Screen";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../../components/ui/states";
import { apiGet } from "../../sync/api";
import { AutomationsTabs, useMergedAutomations } from "./controls";
import { ItemList, useVisiblePoll } from "./items";

const HOUR = 3_600_000;
const SINCE_OPTIONS = [
  { value: "24", label: "Last 24 hours" },
  { value: "72", label: "Last 3 days" },
  { value: "168", label: "Last 7 days" },
] as const;

type State =
  | { status: "loading" }
  | { status: "done"; activity: AutomationActivity }
  | { status: "error"; error: unknown };

/** `/automations/activity`: what every automation took on lately, grouped as in the report. */
export function ActivityView() {
  const ids = useId();
  const phone = useBreakpoint() === "mobile";
  const automations = useMergedAutomations();
  const [hours, setHours] = useState<string>("24");
  const [automationId, setAutomationId] = useState("");
  const [state, setState] = useState<State>({ status: "loading" });
  const options = useMemo(
    () => Object.values(automations).sort((a, b) => a.name.localeCompare(b.name)),
    [automations],
  );

  /** The latest request: a response for an older one (an old filter) is dropped. */
  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const since = new Date(Date.now() - Number(hours) * HOUR).toISOString();
      const activity = await apiGet<AutomationActivity>("/api/automations/activity", {
        since,
        automationId: automationId || undefined,
      });
      if (mine !== request.current) return;
      setState({
        status: "done",
        activity: {
          items: Array.isArray(activity?.items) ? activity.items : [],
          errors: Array.isArray(activity?.errors) ? activity.errors : [],
        },
      });
    } catch (e) {
      if (mine !== request.current) return;
      setState((s) => (s.status === "done" ? s : { status: "error", error: e }));
    }
  }, [hours, automationId]);
  useVisiblePoll(() => void load(), `${hours}:${automationId}`);

  const choose = (set: (v: string) => void) => (v: string) => {
    setState({ status: "loading" });
    set(v);
  };

  let body: React.ReactNode;
  if (state.status === "loading") body = <LoadingState label="Loading automation activity…" />;
  else if (state.status === "error")
    body = (
      <ErrorState
        title="Could not load automation activity"
        error={state.error}
        onRetry={() => {
          setState({ status: "loading" });
          void load();
        }}
      />
    );
  else {
    const { items, errors } = state.activity;
    body = (
      <>
        {errors.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1" data-testid="activity-errors">
            {errors.map((e) => (
              <InlineError
                key={`${e.automationId}:${e.projectId}`}
                error={`${e.automationName}, ${e.projectName}: ${e.message}`}
              />
            ))}
          </div>
        )}
        {items.length === 0 ? (
          <EmptyState
            icon={<Workflow className="size-8" />}
            title="No automation activity yet"
            description="Work your automations take on appears here, from waiting to start to ready for review."
            action={{
              label: "New automation",
              to: "/automations/new",
              icon: <Plus className="size-4" />,
            }}
          />
        ) : (
          <ItemList items={items} showAutomation onChanged={() => void load()} />
        )}
      </>
    );
  }

  return (
    <Screen
      testId="automation-activity"
      title={phone ? "Automations" : "Automation activity"}
      description="What your automations took on, and how far each piece of work got."
      subheader={
        <div className="px-screen pb-1 md:px-0 md:pt-4 md:pb-0">
          <AutomationsTabs current="activity" />
        </div>
      }
    >
      <div className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6">
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <label
            className="flex min-w-0 flex-col gap-1 text-sm font-medium"
            htmlFor={`${ids}-since`}
          >
            Since
            <Select
              id={`${ids}-since`}
              width="auto"
              value={hours}
              onChange={(e) => choose(setHours)(e.target.value)}
            >
              {SINCE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label
            className="flex min-w-0 flex-col gap-1 text-sm font-medium"
            htmlFor={`${ids}-automation`}
          >
            Automation
            <Select
              id={`${ids}-automation`}
              width="auto"
              value={automationId}
              onChange={(e) => choose(setAutomationId)(e.target.value)}
            >
              <option value="">All</option>
              {automationId && !automations[automationId] && (
                <option value={automationId}>Removed automation</option>
              )}
              {options.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </label>
        </div>
        {body}
      </div>
    </Screen>
  );
}

export default ActivityView;
