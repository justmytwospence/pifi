import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import { useSyncStore } from "../../sync/store";
import { useSelectedScope } from "../scopes/selection";
import { type Grouping, parseMetric } from "./metric";
import { boundsFor, parseDay, RANGES, type RangeKind, startOfDay, stripFor } from "./range";

/** The Time page's controls, kept in the URL so a view can be linked and survives a reload. */
export function useTimeState() {
  const [params, setParams] = useSearchParams();
  const [scopeId] = useSelectedScope();
  const rParam = params.get("r");
  const kind: RangeKind = RANGES.includes(rParam as RangeKind) ? (rParam as RangeKind) : "week";
  const anchorKey = params.get("d");
  const anchor = useMemo(() => parseDay(anchorKey) ?? startOfDay(new Date()), [anchorKey]);
  const estimated = params.get("e") !== "0";
  // The focused project: every page reads its numbers for it, and its marks are highlighted.
  const project = params.get("p");
  // What the Overview's map is sized by and its tables sorted by.
  const metric = parseMetric(params.get("by"));
  // What the map groups by, and the model opened in it.
  const grouping: Grouping = params.get("g") === "model" ? "model" : "project";
  const zoomModel = params.get("zm");
  // The Timeline's dial shows the seven days as rings, or the selected day alone.
  const dialDay = params.get("w") === "day";
  const dayParam = params.get("day");
  const day = useMemo(
    () => parseDay(dayParam) ?? (kind === "day" ? anchor : startOfDay(new Date())),
    [dayParam, kind, anchor],
  );
  const bounds = useMemo(() => boundsFor(kind, anchor), [kind, anchor]);
  // The days the Timeline loads and lists.
  const strip = useMemo(() => stripFor(day, anchor), [day, anchor]);
  const set = useCallback(
    (patch: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const focus = useCallback(
    (key: string | null) => set({ p: key !== null && key === project ? null : key }),
    [set, project],
  );
  return {
    kind,
    anchor,
    estimated,
    project,
    metric,
    grouping,
    zoomModel,
    dialDay,
    focus,
    day,
    bounds,
    strip,
    scopeId,
    set,
  };
}
export type TimeState = ReturnType<typeof useTimeState>;

/** The name of a host id. */
export function useHostName(): (id: string) => string {
  const hosts = useSyncStore((s) => s.hosts);
  return useCallback((id: string) => hosts[id]?.name ?? id.slice(0, 10), [hosts]);
}

/** The display name of a project key. */
export function useGroupLabel(): (key: string) => string {
  const projects = useSyncStore((s) => s.projects);
  return useCallback(
    (key: string) => (key === "unassigned" ? "Unassigned" : (projects[key]?.name ?? key)),
    [projects],
  );
}
