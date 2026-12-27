import { useMemo } from "react";
import { useFilter } from "../../prefs";
import { useHosts, useProjects, useSessionBadges, useSyncStore } from "../../sync/store";
import { waitingOf } from "../families/familyWaiting";
import { useFamilies } from "../families/useFamilies";
import { feedCounts, feedSections } from "../feeds/model";
import { useSessionFeeds } from "../feeds/store";
import { useScopeDescriber } from "../scopes/ScopeSelect";
import { effectiveWhere, useSelectedWhere, whereLabel } from "../scopes/where";
import {
  type NavFilter,
  type NavGrouping,
  type NavOutside,
  type NavSort,
  navOrderIds,
  navRowCount,
  pendingTitles,
  readNavFilter,
  readNavPresentation,
} from "./model";
import { useSelectedScope } from "./scopes";
import { buildHome, HOME_SECTIONS } from "./sessionHome";
import { defaultPrefs, FILTER_VALUES, type NavPrefs } from "./sessionListPresentation";
import { useSettledOrder } from "./settledOrder";
import { useArchivedSessions } from "./useArchivedSessions";

/** Everything the session list shows, from the stores and this device's choices; no markup. */
export function useSessionListModel(view: "sessionList" | "navigator", selectedId: string | null) {
  const defaults = defaultPrefs();
  const [stored, storePrefs] = useFilter<NavPrefs>(view, defaults);
  const setPrefs = (next: NavPrefs) => storePrefs({ ...next, rev: 1 });
  const filter = readNavFilter(stored.filter ?? defaults.filter);
  const prefs = {
    // "Current" listed stopped sessions too; the home always does, so the two are one.
    filter: (filter === "current" ? "active" : filter) as NavFilter,
    query: stored.query ?? defaults.query,
    showSubagents: stored.showSubagents ?? defaults.showSubagents,
    needsInputFirst: stored.needsInputFirst ?? defaults.needsInputFirst,
    ...readNavPresentation(stored),
  };
  // The home has fixed sections and order; stored grouping and sort choices are kept, unused.
  const sort: NavSort = "activity";
  const groupBy: NavGrouping = prefs.filter === "archived" ? "none" : "status";
  const hydrated = useSyncStore((s) => s.hydrated);
  const projects = useSyncStore((s) => s.projects);
  const workspaces = useSyncStore((s) => s.workspaces);
  const sessions = useSyncStore((s) => s.sessions);
  const hostsMap = useSyncStore((s) => s.hosts);
  const { scopes, describe: describeScope } = useScopeDescriber();
  const [selectedScopeId, setSelectedScopeId] = useSelectedScope();
  const [storedWhere, setWhere] = useSelectedWhere();
  const where = effectiveWhere(storedWhere, hostsMap);
  const scope = (selectedScopeId ? scopes[selectedScopeId] : null) ?? null;
  const attention = useSyncStore((s) => s.attention);
  const interactions = useSyncStore((s) => s.interactions);
  const issues = useSyncStore((s) => s.issues);
  const hosts = useHosts();
  const projectList = useProjects();
  const archived = useArchivedSessions(prefs.filter === "archived", prefs.query);
  const shownSessions = useMemo(
    () => (prefs.filter === "archived" ? { ...archived.sessions, ...sessions } : sessions),
    [prefs.filter, archived.sessions, sessions],
  );
  const navInput = useMemo(
    () => ({
      projects,
      workspaces,
      sessions: shownSessions,
      hosts: hostsMap,
      attention,
      interactions,
      issues,
    }),
    [projects, workspaces, shownSessions, hostsMap, attention, interactions, issues],
  );
  // One shared poll for every row; a reply usually lands as sessions settle, so sessions is the signal.
  const families = useFamilies(sessions);
  const awaited = useMemo(() => new Set(families.waits.map((w) => w.sessionId)), [families]);
  const navOpts = {
    query: prefs.query,
    showSubagents: prefs.showSubagents,
    scope,
    where,
    awaited,
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: navOpts is rebuilt each render from these
  const liveList = useMemo(
    () => buildHome(navInput, { ...navOpts, filter: prefs.filter, keepId: selectedId }),
    [
      navInput,
      selectedId,
      prefs.filter,
      prefs.query,
      prefs.showSubagents,
      scope,
      where?.kind,
      where?.id,
      where?.kind === "client" ? where.hostId : undefined,
      awaited,
    ],
  );
  // Rows keep their place while two of them trade it back and forth; see useSettledOrder.
  const list = useSettledOrder(
    liveList,
    JSON.stringify([
      prefs.filter,
      prefs.query,
      prefs.showSubagents,
      scope?.id ?? null,
      where?.kind ?? null,
      where?.id ?? null,
      where?.kind === "client" ? where.hostId : null,
    ]),
  );
  // Count matching session IDs, excluding an open row kept only for context.
  // biome-ignore lint/correctness/useExhaustiveDependencies: navOpts is rebuilt each render from these
  const counts = useMemo(() => {
    const out: Partial<Record<NavFilter, number>> = {};
    for (const f of FILTER_VALUES) {
      out[f] = navRowCount(
        f === prefs.filter ? liveList : buildHome(navInput, { ...navOpts, filter: f }),
      );
    }
    return out;
  }, [liveList]);
  // The session that has waited on you longest: the first row under Needs you.
  const latestNeedsInput = useMemo(
    () =>
      liveList.sections
        .find((section) => section.key === HOME_SECTIONS.needs.key)
        ?.rows.find((row) => !row.outside)?.session.id ?? null,
    [liveList],
  );
  // What the run location hides: sessions on other hosts that need you.
  // biome-ignore lint/correctness/useExhaustiveDependencies: navOpts is rebuilt each render from these
  const hiddenNeeds = useMemo(
    () =>
      where
        ? Math.max(
            0,
            navRowCount(buildHome(navInput, { ...navOpts, where: null, filter: "attention" })) -
              navRowCount(buildHome(navInput, { ...navOpts, filter: "attention" })),
          )
        : 0,
    [liveList],
  );
  // The keyboard's Alt+1..9 and next/previous follow what this list shows.
  const orderIds = useMemo(() => navOrderIds(list), [list]);
  const filterInfo: Record<NavFilter, { label: string; title?: string }> = {
    active: { label: "All sessions" },
    attention: { label: "Needs you" },
    current: { label: "All sessions" },
    archived: {
      label: "Archived",
      title: "Sessions you closed, and ones whose branch landed",
    },
  };
  // Sessions other runtimes own (session feeds): their own sections, the same filters applied.
  const feeds = useSessionFeeds();
  const scoped = !!scope;
  const feedFilter = prefs.filter === "active" ? "current" : prefs.filter;
  const external = useMemo(
    () => feedSections(feeds, hostsMap, { query: prefs.query, where, scoped, filter: feedFilter }),
    [feeds, hostsMap, feedFilter, prefs.query, where, scoped],
  );
  const externalCounts = useMemo(
    () => feedCounts(feeds, hostsMap, { query: prefs.query, where, scoped }),
    [feeds, hostsMap, prefs.query, where, scoped],
  );
  const filterOptions = FILTER_VALUES.map((value) => ({
    value,
    ...filterInfo[value],
    count: value === "archived" ? null : (counts[value] ?? 0),
  }));
  const scopeName = scope?.name ?? null;
  const whereName = where ? whereLabel(where, hostsMap) : null;
  // One Clear for all: shown once two filters are set (a single one has its own clear).
  const activeFilters =
    Number(!!scope) +
    Number(!!where) +
    Number(prefs.query !== "") +
    Number(prefs.filter === "attention");
  const anyFilter = activeFilters >= 2;
  const canStart = hydrated && hosts.length > 0 && projectList.length > 0;
  const ready = canStart || (hydrated && Object.values(sessions).some((s) => !s.archivedAt));
  const clearFilters = () => {
    setSelectedScopeId(null);
    setWhere(null);
    setPrefs({
      ...prefs,
      query: "",
      filter: "active",
    });
  };
  const outsideLabel = (r: NavOutside): string =>
    r === "scope"
      ? `Not in ${scopeName ?? "this scope"}`
      : r === "where"
        ? `Not in ${whereName ?? "this place"}`
        : prefs.filter === "attention"
          ? "No input needed"
          : "Not active";
  const badges = useSessionBadges();
  const pending = useMemo(() => pendingTitles(interactions), [interactions]);
  const waiting = useMemo(() => waitingOf(families, sessions), [families, sessions]);
  return {
    stored,
    setPrefs,
    prefs,
    sort,
    groupBy,
    hydrated,
    projects,
    workspaces,
    sessions,
    hostsMap,
    scopes,
    describeScope,
    selectedScopeId,
    setSelectedScopeId,
    storedWhere,
    setWhere,
    where,
    scope,
    attention,
    interactions,
    issues,
    hosts,
    projectList,
    archived,
    shownSessions,
    navInput,
    navOpts,
    hiddenNeeds,
    liveList,
    list,
    counts,
    latestNeedsInput,
    orderIds,
    filterInfo,
    filterOptions,
    scopeName,
    whereName,
    activeFilters,
    anyFilter,
    canStart,
    ready,
    clearFilters,
    outsideLabel,
    badges,
    pending,
    families,
    waiting,
    external,
    externalCounts,
  };
}

export type SessionListModel = ReturnType<typeof useSessionListModel>;
