import { useMemo } from "react";
import { useFilter } from "../../prefs";
import { useHosts, useProjects, useSessionBadges, useSyncStore } from "../../sync/store";
import { waitingOf } from "../families/familyWaiting";
import { useFamilies } from "../families/useFamilies";
import { feedCounts, feedSections } from "../feeds/model";
import { useSessionFeeds } from "../feeds/store";
import { useNavState } from "../keymap/navState";
import { useScopeDescriber } from "../scopes/ScopeSelect";
import { effectiveWhere, useSelectedWhere, whereLabel } from "../scopes/where";
import {
  buildSessionList,
  type NavFilter,
  type NavOutside,
  navNeedsInput,
  navOrderIds,
  navRowCount,
  pendingTitles,
  readNavFilter,
  readNavPresentation,
} from "./model";
import { useSelectedScope } from "./scopes";
import { defaultPrefs, FILTER_VALUES, type NavPrefs } from "./sessionListPresentation";
import { useSettledOrder } from "./settledOrder";
import { useArchivedSessions } from "./useArchivedSessions";

const NO_VISITS: Record<string, number> = {};

/** Everything the session list shows, from the stores and this device's choices; no markup. */
export function useSessionListModel(view: "sessionList" | "navigator", selectedId: string | null) {
  const defaults = defaultPrefs();
  const [stored, storePrefs] = useFilter<NavPrefs>(view, defaults);
  const setPrefs = (next: NavPrefs) => storePrefs({ ...next, rev: 1 });
  const prefs = {
    filter: readNavFilter(stored.filter ?? defaults.filter),
    query: stored.query ?? defaults.query,
    showSubagents: stored.showSubagents ?? defaults.showSubagents,
    needsInputFirst: stored.needsInputFirst ?? defaults.needsInputFirst,
    ...readNavPresentation(stored),
  };
  const { sort } = prefs;
  // The queue is one list, like herdr's agent panel.
  const groupBy = sort === "queue" ? "none" : prefs.groupBy;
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
  const queue = sort === "queue";
  // The queue reorders as sessions are shown, so it follows when each was last shown.
  const visits = useNavState((s) => (queue ? s.visits : NO_VISITS));
  const navOpts = {
    visits,
    query: prefs.query,
    groupBy,
    showSubagents: prefs.showSubagents,
    sort,
    needsInputFirst: prefs.needsInputFirst,
    scope,
    where,
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: navOpts is rebuilt each render from these
  const liveList = useMemo(
    () => buildSessionList(navInput, { ...navOpts, filter: prefs.filter, keepId: selectedId }),
    [
      navInput,
      selectedId,
      prefs.filter,
      prefs.query,
      groupBy,
      prefs.showSubagents,
      sort,
      prefs.needsInputFirst,
      scope,
      where?.kind,
      where?.id,
      where?.kind === "client" ? where.hostId : undefined,
      visits,
    ],
  );
  // Rows keep their place while two of them trade it back and forth; see useSettledOrder.
  const list = useSettledOrder(
    liveList,
    JSON.stringify([
      prefs.filter,
      prefs.query,
      groupBy,
      prefs.showSubagents,
      sort,
      prefs.needsInputFirst,
      scope?.id ?? null,
      where?.kind ?? null,
      where?.id ?? null,
      where?.kind === "client" ? where.hostId : null,
      // The queue puts the open session on top at once, as herdr does.
      queue ? selectedId : null,
    ]),
  );
  // Count matching session IDs, excluding an open row kept only for context.
  // biome-ignore lint/correctness/useExhaustiveDependencies: navOpts is rebuilt each render from these
  const counts = useMemo(() => {
    const out: Partial<Record<NavFilter, number>> = {};
    for (const f of FILTER_VALUES) {
      out[f] = navRowCount(
        f === prefs.filter
          ? liveList
          : buildSessionList(navInput, { ...navOpts, groupBy: "none", filter: f }),
      );
    }
    return out;
  }, [liveList]);
  const latestNeedsInput = useMemo(() => navNeedsInput(liveList).first, [liveList]);
  // The keyboard's Alt+1..9 and next/previous follow what this list shows.
  const orderIds = useMemo(() => navOrderIds(list), [list]);
  const filterInfo: Record<NavFilter, { label: string; title?: string }> = {
    active: { label: "Active", title: "Live sessions, and stopped ones that need you" },
    attention: { label: "Needs input" },
    current: {
      label: "Current",
      title: scope?.source
        ? `Adds stopped sessions on ${scope.name}'s issues, and pinned ones`
        : "Adds stopped sessions you have not closed",
    },
    archived: {
      label: "Archived",
      title: "Sessions you closed, and ones whose branch landed",
    },
  };
  // Sessions other runtimes own (session feeds): their own sections, the same filters applied.
  const feeds = useSessionFeeds();
  const scoped = !!scope;
  const external = useMemo(
    () =>
      feedSections(feeds, hostsMap, { query: prefs.query, where, scoped, filter: prefs.filter }),
    [feeds, hostsMap, prefs.filter, prefs.query, where, scoped],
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
      filter: prefs.filter === "attention" ? "active" : prefs.filter,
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
  // One shared poll for every row; a reply usually lands as sessions settle, so sessions is the signal.
  const families = useFamilies(sessions);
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
    queue,
    visits,
    navOpts,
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
