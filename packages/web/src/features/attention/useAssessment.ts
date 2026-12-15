import type { AssessmentReview, AutomationItem, ReviseAssessment } from "@pifi/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet, apiPost, isApiError } from "../../sync/api";
import { automationPath } from "../automations/controls";
import { useVisiblePoll } from "../automations/items";

/* Automation data behind the Attention page's assessed plans: read only for task-backed reviews. */

/** Items asked for per automation; a full response may leave older ones out. */
export const ITEMS_LIMIT = 500;

/** True for "this endpoint does not exist on this coordinator". */
export function isMissingEndpoint(e: unknown): boolean {
  return isApiError(e) && (e.status === 404 || e.status === 405 || e.status === 501);
}

export interface AutomationItemsState {
  status: "loading" | "done" | "error" | "unsupported";
  items: AutomationItem[];
  /** The response held as many items as asked for: totals are not complete. */
  capped: boolean;
  error: unknown;
}

const LOADING: AutomationItemsState = { status: "loading", items: [], capped: false, error: null };

/**
 * The items of each automation in `automationIds`, one request per distinct automation, again
 * every 30 seconds while the page is visible and whenever `refreshKey` changes. A newer request
 * replaces one in flight; a late answer to a replaced one is ignored.
 */
export function useAutomationItemLists(
  automationIds: string[],
  refreshKey: string,
): { lists: Record<string, AutomationItemsState>; reload: () => void } {
  const ids = useMemo(() => [...new Set(automationIds)].sort(), [automationIds]);
  const [lists, setLists] = useState<Record<string, AutomationItemsState>>({});
  const inflight = useRef(new Map<string, AbortController>());

  const loadOne = useCallback(async (id: string) => {
    inflight.current.get(id)?.abort();
    const ctrl = new AbortController();
    inflight.current.set(id, ctrl);
    try {
      const res = await apiGet<AutomationItem[]>(
        automationPath(id, "/items"),
        { limit: ITEMS_LIMIT },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || inflight.current.get(id) !== ctrl) return;
      const items = Array.isArray(res) ? res : [];
      setLists((s) => ({
        ...s,
        [id]: { status: "done", items, capped: items.length >= ITEMS_LIMIT, error: null },
      }));
    } catch (e) {
      if (ctrl.signal.aborted || inflight.current.get(id) !== ctrl) return;
      setLists((s) => {
        const cur = s[id];
        if (isMissingEndpoint(e)) return { ...s, [id]: { ...LOADING, status: "unsupported" } };
        // A failed refresh keeps what was shown.
        if (cur?.status === "done") return s;
        return { ...s, [id]: { ...LOADING, status: "error", error: e } };
      });
    } finally {
      if (inflight.current.get(id) === ctrl) inflight.current.delete(id);
    }
  }, []);

  const reload = useCallback(() => {
    for (const id of ids) void loadOne(id);
  }, [ids, loadOne]);
  useVisiblePoll(reload, `${ids.join(",")}|${refreshKey}`);
  useEffect(() => {
    const map = inflight.current;
    return () => {
      for (const c of map.values()) c.abort();
      map.clear();
    };
  }, []);

  const out = useMemo(
    () => Object.fromEntries(ids.map((id) => [id, lists[id] ?? LOADING])),
    [ids, lists],
  );
  return { lists: out, reload };
}

export type AssessmentState =
  | { status: "loading" }
  | { status: "done"; assessment: AssessmentReview | null }
  | { status: "error"; error: unknown }
  | { status: "unsupported" };

/**
 * The selected item's assessment (`GET /api/automations/items/:id/assessment`), again every 30
 * seconds while visible and whenever `refreshKey` changes. A new selection starts from loading:
 * the previous item's plan is never shown for it, and answers for another selection are dropped.
 */
export function useAssessmentReview(
  itemId: string | null,
  refreshKey: string,
): { state: AssessmentState; reload: () => void } {
  const [state, setState] = useState<{ key: string | null; value: AssessmentState }>({
    key: null,
    value: { status: "loading" },
  });
  const inflight = useRef<AbortController | null>(null);
  const current = useRef(itemId);
  current.current = itemId;

  const load = useCallback(async () => {
    const id = current.current;
    inflight.current?.abort();
    if (!id) return;
    const ctrl = new AbortController();
    inflight.current = ctrl;
    const fresh = () => !ctrl.signal.aborted && inflight.current === ctrl && current.current === id;
    try {
      const res = await apiGet<{ assessment?: AssessmentReview | null }>(
        `/api/automations/items/${encodeURIComponent(id)}/assessment`,
        undefined,
        ctrl.signal,
      );
      if (!fresh()) return;
      setState({ key: id, value: { status: "done", assessment: res?.assessment ?? null } });
    } catch (e) {
      if (!fresh()) return;
      setState((s) => {
        if (isMissingEndpoint(e)) return { key: id, value: { status: "unsupported" } };
        // A failed refresh keeps the plan that was shown for this item.
        if (s.key === id && s.value.status === "done") return s;
        return { key: id, value: { status: "error", error: e } };
      });
    }
  }, []);
  useVisiblePoll(() => void load(), `${itemId ?? ""}|${refreshKey}`);
  useEffect(() => () => inflight.current?.abort(), []);

  return {
    state: state.key === itemId && itemId ? state.value : { status: "loading" },
    reload: () => void load(),
  };
}

/** Send guidance for another assessment; it never approves implementation. */
export function reviseAssessment(itemId: string, body: ReviseAssessment): Promise<AutomationItem> {
  return apiPost<AutomationItem>(
    `/api/automations/items/${encodeURIComponent(itemId)}/revise`,
    body,
  );
}

/** The longest guidance a revision takes. */
export const GUIDANCE_MAX = 4000;
