import type { Scope, Session } from "@pifi/protocol";
import {
  Archive,
  BellOff,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderGit2,
  MessageCircleQuestion,
  Pencil,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
  Square,
  SquareArrowOutUpRight,
  SquareTerminal,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate } from "react-router";
import { ListDensityContext, useFitDensity } from "../../app/fitDensity";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint, useShortViewport } from "../../app/useBreakpoint";
import { ActionSheet } from "../../components/ui/ActionSheet";
import { Button } from "../../components/ui/Button";
import { ChipTabs } from "../../components/ui/ChipTabs";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuHeading, type MenuItem } from "../../components/ui/Menu";
import { Dialog, Sheet } from "../../components/ui/Overlay";
import { PageHeader, TITLE } from "../../components/ui/PageHeader";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { Reveal } from "../../components/ui/Reveal";
import {
  outcomeStatus,
  REVIEW_STATUS,
  RUNTIME_STATUS,
  StatusChip,
  type StatusInfo,
  sessionRuntimeStatus,
} from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { StatusPill } from "../../components/ui/StatusPill";
import { type SwipeAction, SwipeRow } from "../../components/ui/SwipeRow";
import { EmptyState, ErrorState, ListLoading } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { useFlipList } from "../../lib/useFlipList";
import { LONG_PRESS_CLASS, useLongPress } from "../../lib/useLongPress";
import { useFilter } from "../../prefs";
import {
  isActiveProject,
  useHosts,
  useProjects,
  useSession,
  useSessionBadges,
  useSyncStore,
} from "../../sync/store";
import { openInClient } from "../clients/OpenInClient";
import { githubRepository } from "../discovery/model";
import { type Waiting, waitingOf } from "../families/familyWaiting";
import { useFamilies } from "../families/useFamilies";
import { useNavState } from "../keymap/navState";
import { useAltHeld } from "../keymap/overlays";
import { isMac } from "../keymap/platform";
import { publishSessionOrder, useSessionOrder } from "../keymap/sessionOrder";
import { emptyScopeState, scopeOptionLabel } from "../scopes/describe";
import { ScopeDialog } from "../scopes/ScopeDialog";
import { useScopeDescriber } from "../scopes/ScopeSelect";
import {
  effectiveWhere,
  runLocationOptions,
  sameWhere,
  useSelectedWhere,
  type Where,
  whereLabel,
} from "../scopes/where";
import { AdapterSlot } from "./AdapterSlots";
import { sessionMenuItems } from "./ConversationHeader";
import { useSessionContext } from "./hooks";
import {
  buildSessionList,
  isBusy,
  isLive,
  NAV_GROUPINGS,
  NAV_SORTS,
  type NavFilter,
  type NavGrouping,
  type NavOutside,
  type NavRow,
  type NavSection,
  type NavSort,
  navNeedsInput,
  navOrderIds,
  navOutsideRow,
  navRowCount,
  pendingTitles,
  readNavFilter,
  readNavPresentation,
  rowPreview,
  type StatusBucket,
  sessionNameTooltip,
} from "./model";
import { useSessionName } from "./place";
import { archiveWithUndo, clearNeedsInput } from "./rowActions";
import { useSessionActions } from "./SessionActions";
import { useSelectedScope } from "./scopes";
import { shortActivity } from "./sessionListPresentation";
import { useSettledOrder } from "./settledOrder";
import { useArchivedSessions } from "./useArchivedSessions";

interface NavPrefs {
  filter: NavFilter;
  query: string;
  groupBy: NavGrouping;
  sort: NavSort;
  showSubagents: boolean;
  needsInputFirst: boolean;
  /** 1 once the list has been changed since grouping by status became the default. */
  rev?: number;
}

const FILTER_VALUES = ["active", "attention", "current", "archived"] as const;

const NO_VISITS: Record<string, number> = {};

function defaultPrefs(): NavPrefs {
  return {
    filter: "active",
    query: "",
    groupBy: "status",
    sort: "activity",
    showSubagents: false,
    needsInputFirst: true,
  };
}

export interface NavigatorProps {
  selectedId: string | null;
  onNewSession: (projectId?: string) => void;
  onBrowseRepository: (projectId: string) => void;
  /** "pane" for the desktop navigator, "screen" for the mobile session list. */
  variant: "pane" | "screen";
  className?: string;
  style?: CSSProperties;
}

/** A flat list of sessions, with optional grouping and independent filters and sorting. */
export function Navigator({
  selectedId,
  onNewSession,
  onBrowseRepository,
  variant,
  className,
  style,
}: NavigatorProps) {
  const screen = variant === "screen";
  // A phone on its side keeps the search behind a button and the filters on one row, as a phone
  // does, so the list keeps the height.
  const short = useShortViewport();
  const breakpoint = useBreakpoint();
  const tuckSearch = screen || short;
  const defaults = defaultPrefs();
  const [stored, storePrefs] = useFilter<NavPrefs>(screen ? "sessionList" : "navigator", defaults);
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
  // Rows glide to their new place when the order changes, so the eye can follow them.
  const listRef = useRef<HTMLDivElement>(null);
  useFlipList(listRef);
  const fit = useFitDensity(() => (listRef.current ? [listRef.current] : []), {
    locked: prefs.query !== "",
  });
  const projects = useSyncStore((s) => s.projects);
  const workspaces = useSyncStore((s) => s.workspaces);
  const sessions = useSyncStore((s) => s.sessions);
  const hostsMap = useSyncStore((s) => s.hosts);
  const { scopes, describe: describeScope } = useScopeDescriber();
  const [selectedScopeId, setSelectedScopeId] = useSelectedScope();
  const [storedWhere, setWhere] = useSelectedWhere();
  const where = effectiveWhere(storedWhere, hostsMap);
  const [editingScope, setEditingScope] = useState<string | "new" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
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
  useEffect(() => {
    if (!screen && prefs.filter !== "archived") publishSessionOrder(orderIds);
  }, [orderIds, screen, prefs.filter]);
  const navigate = useNavigate();
  const viewItems: (MenuItem | MenuHeading | "separator")[] = [
    { id: "group-heading", heading: "Group by" },
    ...NAV_GROUPINGS.map(
      (g): MenuItem => ({
        id: `group-${g.value}`,
        label: g.label,
        hint: g.hint,
        kind: "radio",
        checked: !queue && groupBy === g.value,
        disabled: queue,
        ...(queue ? { hint: "The queue is one list" } : {}),
        onSelect: () => setPrefs({ ...prefs, groupBy: g.value }),
      }),
    ),
    "separator",
    { id: "sort-heading", heading: "Sort by" },
    ...NAV_SORTS.map(
      (s): MenuItem => ({
        id: `sort-${s.value}`,
        label: s.label,
        hint: s.hint,
        kind: "radio",
        checked: sort === s.value,
        onSelect: () => setPrefs({ ...prefs, sort: s.value }),
      }),
    ),
    {
      id: "needs-first",
      label: "Needs input first",
      kind: "checkbox",
      checked: prefs.needsInputFirst,
      disabled: queue,
      onSelect: () => setPrefs({ ...prefs, needsInputFirst: !prefs.needsInputFirst }),
    },
    "separator",
    {
      id: "subagents",
      label: "Show subagents",
      hint: "List sessions started by another session",
      kind: "checkbox",
      checked: prefs.showSubagents,
      onSelect: () => setPrefs({ ...prefs, showSubagents: !prefs.showSubagents }),
    },
    "separator",
    ...(scope
      ? [
          {
            id: "open-scope-in",
            label: "Open scope in…",
            description: `Show every live session in ${scope.name}, not only the rows shown here, once in a client`,
            icon: <SquareArrowOutUpRight aria-hidden className="size-4" />,
            onSelect: () => openInClient({ kind: "scope", id: scope.id }, scope.name),
          } satisfies MenuItem,
        ]
      : []),
    {
      id: "filter-location",
      label: "Filter by run location…",
      icon: <Server aria-hidden className="size-4" />,
      onSelect: () => setLocationOpen(true),
    },
  ];
  if (latestNeedsInput) {
    viewItems.push({
      id: "needs-input-jump",
      label: "Open latest session needing input",
      icon: <MessageCircleQuestion className="size-4" />,
      onSelect: () =>
        navigate(`/code/${encodeURIComponent(latestNeedsInput)}`, { state: BACK_STATE }),
    });
  }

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
  const filterOptions = FILTER_VALUES.map((value) => ({
    value,
    ...filterInfo[value],
    count: value === "archived" ? null : (counts[value] ?? 0),
  }));
  const scopeName = scope?.name ?? null;
  const whereName = where ? whereLabel(where, hostsMap) : null;
  const searchShown = !tuckSearch || searchOpen || prefs.query !== "";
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
    setSearchOpen(false);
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
  const [collapsed, setCollapsed] = useFilter<string[]>("navigator-collapsed", []);
  const [rowActions, setRowActions] = useState<{
    id: string;
    open: boolean;
    intent: RowIntent;
    n: number;
  }>({ id: "", open: false, intent: "sheet", n: 0 });
  const rowProps = {
    selectedId,
    framed: !screen && !short && breakpoint === "desktop",
    now: new Date(),
    scopeName,
    outsideLabel,
    badges,
    pendingTitles: pending,
    waiting,
    onRowActions: screen
      ? (id: string, intent: RowIntent) =>
          setRowActions((r) => ({ id, open: intent === "sheet", intent, n: r.n + 1 }))
      : undefined,
  };
  let body: ReactNode;
  if (!hydrated) {
    body = <ListLoading label="Loading sessions…" />;
  } else if (hosts.length === 0 && list.rows.length === 0 && list.sections.length === 0) {
    body = (
      <EmptyState
        icon={<Server className="size-8" />}
        title="Connect a host"
        description="Sessions run on a host: a computer with Pi and the PiFi host agent."
        action={{ label: "Connect a host", to: "/settings/hosts" }}
        secondaryAction={
          projectList.length === 0
            ? { label: "Connect GitHub", to: "/settings/projects" }
            : undefined
        }
      />
    );
  } else if (projectList.length === 0 && list.rows.length === 0 && list.sections.length === 0) {
    body = (
      <EmptyState
        icon={<FolderGit2 className="size-8" />}
        title="No active projects"
        description="Connect GitHub in Settings to see the repositories you share."
        action={{ label: "Open Projects", to: "/settings/projects" }}
      />
    );
  } else if (prefs.filter === "archived" && archived.loading && navRowCount(list) === 0) {
    body = <ListLoading label="Loading archived sessions…" />;
  } else if (prefs.filter === "archived" && archived.error && navRowCount(list) === 0) {
    body = <ErrorState compact title="Could not load archived sessions" error={archived.error} />;
  } else if (!counts[prefs.filter]) {
    const kept = navOutsideRow(list);
    const statusTitle = (what: string | null) => {
      const inWhat = what ? ` in ${what}` : "";
      return prefs.filter === "attention"
        ? `Nothing needs your input${inWhat}`
        : prefs.filter === "active"
          ? `No active sessions${inWhat}`
          : prefs.filter === "archived"
            ? `No archived sessions${inWhat}`
            : what
              ? `No sessions${inWhat}`
              : "No sessions yet";
    };
    const showAll =
      prefs.filter !== "current"
        ? { label: "Show current", onClick: () => setPrefs({ ...prefs, filter: "current" }) }
        : undefined;
    const empty = prefs.query ? (
      <EmptyState
        icon={<Search className="size-8" />}
        title="No matches"
        description={`Nothing matches "${prefs.query}".`}
        action={{ label: "Clear search", onClick: () => setPrefs({ ...prefs, query: "" }) }}
      />
    ) : where ? (
      <EmptyState
        title={statusTitle(whereName)}
        description={
          where.kind === "client"
            ? "Terminal filters show only sessions running there now."
            : scope
              ? `No session in ${scope.name} runs on this host.`
              : "No session runs on this host."
        }
        action={{ label: "Clear run location", onClick: () => setWhere(null) }}
        secondaryAction={where.kind === "host" ? showAll : undefined}
      />
    ) : scope ? (
      <EmptyState
        {...emptyScopeState(scope, {
          filter: prefs.filter,
          source: describeScope(scope),
          origin: window.location.host,
        })}
        action={{ label: "New session", onClick: () => onNewSession() }}
        secondaryAction={
          showAll ?? { label: "All sessions", onClick: () => setSelectedScopeId(null) }
        }
      />
    ) : (
      <EmptyState
        title={statusTitle(null)}
        description={
          prefs.filter === "archived"
            ? "Sessions you close, and sessions whose branch landed or whose worktree was removed, are kept here."
            : "Start a session in one of your projects."
        }
        action={{ label: "New session", onClick: () => onNewSession() }}
        secondaryAction={showAll}
      />
    );
    body = (
      <>
        {empty}
        {kept && (
          <ul aria-label="Open session" className="flex min-w-0 flex-col gap-0.5 pb-2">
            <SessionRow row={kept} {...rowProps} />
          </ul>
        )}
      </>
    );
  } else if (groupBy === "none") {
    body = (
      <ul aria-label="Sessions" className="flex min-w-0 flex-col gap-0.5 pb-4">
        {list.rows.map((row) => (
          <SessionRow key={row.session.id} row={row} {...rowProps} />
        ))}
      </ul>
    );
  } else {
    body = (
      <div className="flex min-w-0 flex-col gap-2 pb-4">
        {list.sections.map((section) => {
          const host = section.hostId ? hostsMap[section.hostId] : null;
          const location: Where | null =
            host && !host.revokedAt ? { kind: "host", id: host.id } : null;
          const previous = section.projectId ? projects[section.projectId] : null;
          const project = previous && isActiveProject(previous) ? previous : null;
          return (
            <SessionGroup
              key={section.key}
              section={section}
              groupBy={groupBy}
              onNew={project ? () => onNewSession(project.id) : undefined}
              onOpenIn={
                project
                  ? () => openInClient({ kind: "project", id: project.id }, project.name)
                  : undefined
              }
              onBrowse={
                project && githubRepository(project)
                  ? () => onBrowseRepository(project.id)
                  : undefined
              }
              onOnly={
                location && !sameWhere(location, where) ? () => setWhere(location) : undefined
              }
              collapsed={collapsed.includes(section.key)}
              onToggle={() =>
                setCollapsed(
                  collapsed.includes(section.key)
                    ? collapsed.filter((k) => k !== section.key)
                    : [...collapsed, section.key],
                )
              }
              {...rowProps}
            />
          );
        })}
      </div>
    );
  }

  const scopePicker = (
    <ViewFilter
      scopes={scopes}
      scope={scope}
      title={scope ? describeScope(scope) : undefined}
      onChange={setSelectedScopeId}
      onNew={() => setEditingScope("new")}
      onEdit={scope ? () => setEditingScope(scope.id) : undefined}
    />
  );
  const clearButton = anyFilter && (
    <button
      type="button"
      data-testid="clear-filters"
      onClick={clearFilters}
      className="tap ml-auto inline-flex h-8 shrink-0 items-center rounded-md px-1.5 text-xs font-medium text-accent hover:underline"
    >
      Clear
    </button>
  );

  const searchField = (
    <div className="relative min-w-0 flex-1">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle"
      />
      <TextInput
        type="search"
        aria-label="Search sessions"
        data-keyboard-search
        placeholder="Search sessions"
        title={screen ? undefined : `Search everything: ${isMac() ? "⌘K" : "Ctrl+K"}`}
        value={prefs.query}
        autoFocus={tuckSearch && searchOpen && !prefs.query}
        onChange={(e) => setPrefs({ ...prefs, query: e.target.value })}
        className="h-9 rounded-lg border-transparent bg-surface pl-8"
      />
    </div>
  );
  const closeSearch = () => {
    setSearchOpen(false);
    if (prefs.query) setPrefs({ ...prefs, query: "" });
  };

  return (
    <nav
      data-testid="navigator"
      data-keyboard-scope
      data-keyboard-default
      data-keyboard-pane
      tabIndex={-1}
      aria-label="Sessions"
      style={style}
      className={cn("flex min-h-0 min-w-0 flex-col bg-bg", className)}
    >
      <div data-testid="navigator-header" className="shrink-0">
        <PageHeader
          title={
            <h2 aria-label="Sessions" className="flex min-w-0 flex-1">
              {ready ? scopePicker : <span className={TITLE}>Sessions</span>}
            </h2>
          }
          actions={
            <>
              {tuckSearch && ready && (
                <IconButton
                  data-testid="toggle-search"
                  label="Search sessions"
                  aria-expanded={false}
                  className="size-11 pointer-fine:size-9"
                  icon={<Search aria-hidden className="size-5" />}
                  onClick={() => setSearchOpen(true)}
                />
              )}
              <button
                type="button"
                data-testid="new-session"
                aria-label="New session"
                className="tap inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-55 pointer-fine:size-8"
                onClick={() => onNewSession()}
                disabled={!canStart}
                title={
                  hydrated && hosts.length === 0
                    ? "Connect a host to start sessions"
                    : hydrated && projectList.length === 0
                      ? "Connect GitHub to start project sessions"
                      : "New session"
                }
              >
                <Plus aria-hidden className="size-5" />
              </button>
            </>
          }
          search={
            tuckSearch && ready && searchShown
              ? { field: searchField, onCancel: closeSearch, cancelTestId: "toggle-search" }
              : null
          }
        >
          {!tuckSearch && ready && <div className="flex pb-1.5">{searchField}</div>}
          {ready && (
            <div data-testid="session-filters" className="flex min-w-0 items-start gap-1 pb-1">
              <ChipTabs
                className="flex-1"
                wrap={!screen && !short}
                label="Session filter"
                options={filterOptions.map(({ count, ...option }) => ({
                  ...option,
                  badge: <FilterCount value={option.value} count={count} />,
                }))}
                value={prefs.filter}
                onChange={(v) => setPrefs({ ...prefs, filter: v })}
              />
              <Menu
                label="View options"
                items={viewItems}
                trigger={(p) => (
                  <IconButton
                    {...p}
                    size="sm"
                    label="View options"
                    className="size-11 shrink-0 pointer-fine:size-8"
                    icon={<SlidersHorizontal aria-hidden className="size-[18px]" />}
                  />
                )}
              />
            </div>
          )}
          {ready && (whereName || anyFilter) && (
            <div data-testid="navigator-filters" className="flex min-w-0 items-center gap-2 pb-1">
              {whereName && <RunLocationChip value={whereName} onClear={() => setWhere(null)} />}
              {clearButton}
            </div>
          )}
        </PageHeader>
        <ScopeDialog
          editing={editingScope}
          onClose={() => setEditingScope(null)}
          onSaved={(id) => setSelectedScopeId(id)}
        />
      </div>
      {locationOpen && (
        <RunLocationDialog
          screen={screen}
          options={runLocationOptions(hostsMap, sessions)}
          value={where}
          valueLabel={whereName}
          onClose={() => setLocationOpen(false)}
          onChange={(choice) => {
            setWhere(choice);
            setLocationOpen(false);
          }}
        />
      )}
      <AdapterSlot sessionId={selectedId} placement="sidebar.header" />
      <div
        ref={listRef}
        data-scroll-root
        data-list-density={fit.density}
        data-density-animate={fit.animate ? "" : undefined}
        className={cn(
          // Rows fade out under the header instead of vanishing at an unseen line.
          "@container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg px-2 pt-2 [mask-image:linear-gradient(to_bottom,transparent,black_14px)]",
          screen && "pb-[var(--shell-bottom,0px)]",
        )}
      >
        <ListDensityContext.Provider value={fit.density}>
          {body}
          {prefs.filter === "archived" && archived.more && (
            <div className="flex justify-center pb-4">
              <Button variant="ghost" size="sm" busy={archived.loading} onClick={archived.loadMore}>
                Load older
              </Button>
            </div>
          )}
          <div data-fit-end="" aria-hidden />
        </ListDensityContext.Provider>
      </div>
      <RowActionsHost
        sessionId={rowActions.id || null}
        intent={rowActions.intent}
        n={rowActions.n}
        open={rowActions.open}
        onClose={() => setRowActions((r) => ({ ...r, open: false }))}
      />
      <AdapterSlot sessionId={selectedId} placement="sidebar.footer" />
    </nav>
  );
}

const SECTION_HEADING = "text-xs font-semibold text-subtle";

function FilterCount({ value, count }: { value: string; count: number | null }) {
  if (count === null) return null;
  return (
    <span data-testid={`filter-count-${value}`} className="text-xs tabular-nums opacity-60">
      {count}
    </span>
  );
}

/** The visible chip and its native picker share the same bounds. */
function ViewFilter({
  scopes,
  scope,
  title,
  onChange,
  onNew,
  onEdit,
}: {
  scopes: Record<string, Scope>;
  scope: Scope | null;
  title?: string;
  onChange: (id: string | null) => void;
  onNew: () => void;
  onEdit?: () => void;
}) {
  return (
    <div
      data-testid="scope-chip"
      data-active={scope ? "true" : undefined}
      className="relative flex h-11 w-fit max-w-full min-w-0 items-center pointer-fine:h-9"
    >
      <span aria-hidden className="pointer-events-none flex min-w-0 items-center gap-1.5">
        <span className={TITLE}>{scope?.name ?? "All sessions"}</span>
        <ChevronDown className="size-4 shrink-0 text-subtle" />
      </span>
      <select
        aria-label="Scope"
        value={scope?.id ?? ""}
        title={title}
        onChange={(e) => {
          const value = e.currentTarget.value;
          if (value === "__new" || value === "__edit") {
            e.currentTarget.value = scope?.id ?? "";
            if (value === "__new") onNew();
            else onEdit?.();
          } else onChange(value || null);
        }}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-lg bg-transparent text-transparent [&>option]:text-text"
      >
        <option value="">All sessions</option>
        {Object.values(scopes).map((v) => (
          <option key={v.id} value={v.id}>
            {scopeOptionLabel(v)}
          </option>
        ))}
        {onEdit && <option value="__edit">Edit scope…</option>}
        <option value="__new">New scope…</option>
      </select>
    </div>
  );
}

function RunLocationChip({ value, onClear }: { value: string; onClear: () => void }) {
  return (
    <div
      data-testid="where-chip"
      data-active="true"
      title={`Run location: ${value}`}
      className="flex h-11 min-w-0 items-center gap-1.5 text-sm pointer-fine:h-8"
    >
      <span className="shrink-0 text-xs text-muted">Run location:</span>
      <span className="min-w-0 truncate font-medium text-accent">{value}</span>
      <IconButton
        size="sm"
        label="Clear run location"
        icon={<X className="size-3.5" />}
        onClick={onClear}
      />
    </div>
  );
}

function RunLocationDialog({
  screen,
  options,
  value,
  valueLabel,
  onChange,
  onClose,
}: {
  screen: boolean;
  options: ReturnType<typeof runLocationOptions>;
  value: Where | null;
  valueLabel: string | null;
  onChange: (where: Where | null) => void;
  onClose: () => void;
}) {
  const Surface = screen ? Sheet : Dialog;
  const ref = useRef<HTMLSelectElement>(null);
  const choices = [...options.hosts, ...options.clients];
  const choiceKey = (where: Where) =>
    where.kind === "host"
      ? JSON.stringify(["host", where.id])
      : JSON.stringify(["client", where.hostId ?? null, where.id]);
  const selected = value && choices.find((choice) => sameWhere(choice.where, value));
  const selectedKey = selected ? choiceKey(selected.where) : value ? "unavailable" : "";
  const renderOptions = (items: typeof choices) =>
    items.map(({ where, label }) => {
      const key = choiceKey(where);
      return (
        <option key={key} value={key}>
          {label}
        </option>
      );
    });
  return (
    <Surface
      open
      onClose={onClose}
      title="Filter by run location"
      description="Terminal choices show where sessions are running now."
      initialFocus={ref}
      footer={<Button onClick={onClose}>Cancel</Button>}
    >
      <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
        Run location
        <select
          ref={ref}
          value={selectedKey}
          className="tap w-full min-w-0 rounded-md border border-border bg-surface px-2 py-2 text-sm"
          onChange={(e) => {
            const key = e.currentTarget.value;
            if (key !== "unavailable")
              onChange(choices.find(({ where }) => choiceKey(where) === key)?.where ?? null);
          }}
        >
          <option value="">Any location</option>
          {selectedKey === "unavailable" && (
            <option value="unavailable">{valueLabel} (current filter)</option>
          )}
          {options.hosts.length > 0 && (
            <optgroup label="Host">{renderOptions(options.hosts)}</optgroup>
          )}
          {options.clients.length > 0 && (
            <optgroup label="Current terminal">{renderOptions(options.clients)}</optgroup>
          )}
        </select>
      </label>
    </Surface>
  );
}

interface RowProps {
  selectedId: string | null;
  framed: boolean;
  now: Date;
  scopeName: string | null;
  /** The marker on the open session's row when a filter excludes it. */
  outsideLabel: (r: NavOutside) => string;
  /** `session.badge` contributions per session. */
  badges: ReturnType<typeof useSessionBadges>;
  /** The oldest pending question of each session. */
  pendingTitles: Map<string, string>;
  /** Per session, the replies it waits on and the titles of the sessions that owe them. */
  waiting: Map<string, Waiting>;
  /** Phone: open a session's actions sheet, or run one of them (long-press and swipe actions). */
  onRowActions?: (sessionId: string, intent: RowIntent) => void;
}

const BADGE_TONE = {
  default: "text-text",
  muted: "text-muted",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const;

/** The status each status-group heading draws as a pill. */
const BUCKET_STATUS: Record<StatusBucket, StatusInfo> = {
  needs_input: RUNTIME_STATUS.waiting_input,
  failed: RUNTIME_STATUS.failed,
  review: REVIEW_STATUS,
  running: RUNTIME_STATUS.running,
  idle: RUNTIME_STATUS.idle,
};

const NO_BADGES: ReturnType<typeof useSessionBadges>[string] = [];

function SessionGroup({
  section,
  groupBy,
  onNew,
  onOpenIn,
  onBrowse,
  onOnly,
  collapsed,
  onToggle,
  ...rowProps
}: RowProps & {
  section: NavSection;
  groupBy: NavGrouping;
  collapsed: boolean;
  onToggle: () => void;
  onNew?: () => void;
  onOpenIn?: () => void;
  onBrowse?: () => void;
  onOnly?: () => void;
}) {
  const headingId = useId();
  const listId = useId();
  const count = section.rows.filter((row) => !row.outside).length;
  const projectCard = rowProps.framed && groupBy === "project";
  return (
    <section
      data-testid="session-group"
      aria-labelledby={headingId}
      className={cn(
        "min-w-0",
        projectCard && "rounded-lg bg-surface-2/45 ring-1 ring-border ring-inset",
      )}
    >
      <div
        data-flip-id={`group:${section.key}`}
        className={cn(
          "flex min-w-0 items-center gap-1.5 px-2",
          projectCard ? "py-1" : "pt-2 pb-0.5",
        )}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={listId}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${section.label}`}
          onClick={onToggle}
          className="tap -ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-subtle hover:bg-surface-2 hover:text-text"
        >
          <ChevronRight
            aria-hidden
            className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")}
          />
        </button>
        <h3
          id={headingId}
          title={section.label}
          className={cn(
            SECTION_HEADING,
            "flex min-w-0 items-center gap-1.5 truncate",
            groupBy === "status" && "text-text",
          )}
        >
          {groupBy === "status" ? (
            <StatusPill
              status={BUCKET_STATUS[section.key.slice(2) as StatusBucket]}
              label={section.label}
            />
          ) : (
            <>
              {groupBy === "project" && <ProjectAvatar name={section.label} />}
              <span className="truncate">{section.label}</span>
            </>
          )}
        </h3>
        <span className="flex-1" />
        {section.hostState && section.hostState !== "connected" && (
          <StatusChip kind="host" value={section.hostState} size="sm" />
        )}
        <span className="shrink-0 text-xs text-subtle tabular-nums">
          {count}
          <span className="sr-only"> {count === 1 ? "session" : "sessions"}</span>
        </span>
        {onOnly && (
          <button
            type="button"
            data-testid="group-only"
            aria-label={`Only ${section.label}`}
            title={`Show only sessions on ${section.label}`}
            onClick={onOnly}
            className="tap shrink-0 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-text"
          >
            Only this
          </button>
        )}
        {onBrowse && (
          <IconButton
            size="sm"
            label={`Browse repository issues in ${section.label}`}
            icon={<BookOpen aria-hidden className="size-4" />}
            onClick={onBrowse}
            className="size-7"
          />
        )}
        {onOpenIn && (
          <IconButton
            size="sm"
            label={`Open all of ${section.label} in…`}
            icon={<SquareArrowOutUpRight aria-hidden className="size-4" />}
            onClick={onOpenIn}
            className="size-7"
          />
        )}
        {onNew && (
          <IconButton
            size="sm"
            label={`New session in ${section.label}`}
            icon={<Plus aria-hidden className="size-4" />}
            onClick={onNew}
            className="size-7"
          />
        )}
      </div>
      <ul
        id={listId}
        aria-labelledby={headingId}
        className={cn(
          "flex min-w-0 flex-col gap-0.5",
          projectCard ? "pr-1 pb-1 pl-2 empty:hidden" : "mt-1",
        )}
      >
        {(collapsed
          ? section.rows.filter((r) => r.session.id === rowProps.selectedId)
          : section.rows
        ).map((row) => (
          <SessionRow key={row.session.id} row={row} groupBy={groupBy} {...rowProps} />
        ))}
      </ul>
    </section>
  );
}

function SessionRowContent({
  row,
  groupBy,
  pending,
  badges,
  scopeName,
  outsideLabel,
  activity,
  waiting,
}: {
  row: NavRow;
  groupBy: NavGrouping;
  pending: string | null;
  badges: typeof NO_BADGES;
  /** The replies this session waits on, with the sessions that owe them. */
  waiting: Waiting | null;
  scopeName: string | null;
  outsideLabel: RowProps["outsideLabel"];
  /** The last-activity time, beside the title. */
  activity: ReactNode;
}) {
  const { session, where, issue, name } = row;
  const status = row.attention ? RUNTIME_STATUS.waiting_input : rowStatusFor(row);
  const branch = row.branch !== session.title && row.branch !== row.project ? row.branch : null;
  const identity =
    session.provenance === "subagent"
      ? ["Subagent", groupBy === "project" ? null : row.project, branch].filter(Boolean).join(" · ")
      : name.context;
  const meta = [identity, issue ? `#${issue.number}` : null].filter(Boolean).join(" · ");
  // A question or a failure is shown at every density; an ordinary reply from Standard up.
  const urgent = !!pending?.trim() || session.runtime === "failed";
  const preview = rowPreview(session, pending);
  const showPreview = !!preview && preview.trim() !== name.primary;
  const previewOnLine2 = urgent && showPreview;
  const showWhere = !!where && (groupBy !== "host" || where.kind === "terminal");
  const identityLine = (
    <>
      {identity && row.project && groupBy !== "project" && <ProjectAvatar name={row.project} />}
      <span className="min-w-0 flex-1 truncate" title={meta || undefined}>
        {meta}
      </span>
    </>
  );
  return (
    <>
      <span className="flex h-5 shrink-0 items-center">
        <StatusGlyph data-testid="row-status" status={status} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="flex min-w-0 items-baseline gap-2">
          {/* Only under its starter: elsewhere the arrow points at a row that is not above it. */}
          {row.startedDepth === 1 && (
            <span
              aria-hidden
              data-testid="row-started"
              title="Started by another session"
              className="-mr-1 shrink-0 text-subtle"
            >
              ↳
            </span>
          )}
          <span
            data-testid="session-title"
            className="min-w-0 flex-1 truncate text-[15px] leading-5 font-semibold pointer-fine:text-sm"
            title={sessionNameTooltip(name, session.title)}
          >
            {name.primary}
          </span>
          {activity}
        </span>
        {(previewOnLine2 || meta || row.leaves || row.outside || waiting || badges.length > 0) && (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted">
            {previewOnLine2 ? (
              <span
                data-testid="row-preview"
                className={cn("min-w-0 flex-1 truncate", pending?.trim() && "text-warning")}
                title={preview ?? undefined}
              >
                {preview}
              </span>
            ) : (
              identityLine
            )}
            {row.leaves && (
              <span
                data-testid="row-no-issue"
                className="shrink-0 rounded bg-surface-2 px-1.5"
                title={`In ${scopeName ?? "this scope"} only while it is live. Pin it or link an issue to keep it.`}
              >
                No issue
              </span>
            )}
            {waiting && (
              <span
                data-testid="row-waiting"
                title={`Waiting on a reply from ${waiting.on}`}
                className="max-w-[40%] shrink-0 truncate rounded bg-surface-2 px-1.5"
              >
                waiting on {waiting.count}
              </span>
            )}
            {row.outside && (
              <span
                data-testid="row-outside"
                data-reason={row.outside}
                className="max-w-[40%] shrink-0 truncate rounded bg-surface-2 px-1.5"
                title="Listed because it is open"
              >
                {outsideLabel(row.outside)}
              </span>
            )}
            {badges.slice(0, 2).map((b) => (
              <span
                key={`${b.adapterId}:${b.id}`}
                data-testid="row-badge"
                title={b.text}
                className={cn(
                  "max-w-[30%] shrink-0 truncate rounded bg-surface-2 px-1.5",
                  BADGE_TONE[b.tone ?? "muted"],
                )}
              >
                {b.text}
              </span>
            ))}
          </span>
        )}
        {previewOnLine2 && meta && (
          <Reveal as="span" at={["standard", "comfortable"]} className="pt-0.5">
            <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted">
              {identityLine}
            </span>
          </Reveal>
        )}
        {!urgent && showPreview && (
          <>
            <Reveal as="span" at={["standard"]} className="pt-0.5">
              <span
                data-testid="row-preview"
                className="block truncate text-xs leading-4 text-muted"
                title={preview ?? undefined}
              >
                {preview}
              </span>
            </Reveal>
            <Reveal as="span" at={["comfortable"]} className="pt-0.5">
              <span
                data-testid="row-preview-full"
                className="line-clamp-2 break-words text-xs leading-4 text-muted"
              >
                {preview}
              </span>
            </Reveal>
          </>
        )}
        {(showWhere || issue) && (
          <Reveal as="span" at={["comfortable"]} className="pt-0.5">
            <span
              data-testid="row-details"
              className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-subtle"
            >
              {showWhere && where && (
                <span
                  data-testid="row-where"
                  title={where.label}
                  className="flex max-w-[45%] shrink-0 items-center gap-1"
                >
                  {where.kind === "terminal" ? (
                    <SquareTerminal aria-hidden className="size-3.5 shrink-0" />
                  ) : (
                    <Server aria-hidden className="size-3.5 shrink-0" />
                  )}
                  <span className="truncate">{where.label}</span>
                </span>
              )}
              {issue && (
                <span className="min-w-0 truncate" title={issue.title}>
                  #{issue.number} {issue.title}
                </span>
              )}
            </span>
          </Reveal>
        )}
      </span>
    </>
  );
}

function SessionRow({
  row,
  groupBy = "none",
  ...rowProps
}: RowProps & {
  row: NavRow;
  groupBy?: NavGrouping;
}) {
  const { selectedId, now, scopeName, outsideLabel, onRowActions } = rowProps;
  const { session, attention } = row;
  const press = useLongPress(() => onRowActions?.(session.id, "sheet"), {
    enabled: !!onRowActions,
  });
  const selected = session.id === selectedId;
  const pending = rowProps.pendingTitles.get(session.id) ?? null;
  const altHeld = useAltHeld((s) => s.held);
  const position = useSessionOrder((s) => s.ids.indexOf(session.id));
  const mark = useNavState((s) => Object.entries(s.marks).find(([, id]) => id === session.id)?.[0]);
  const keyBadge = altHeld && position >= 0 && position < 9 ? String(position + 1) : (mark ?? null);
  // A plugin's badge says what is happening in a running Pi; once Pi is gone it is only what
  // was last said, so a session that is not live shows none.
  const badges = isLive(session) ? (rowProps.badges[session.id] ?? NO_BADGES) : NO_BADGES;
  const at = session.lastActivityAt;
  const activity = new Date(at);
  const valid = Number.isFinite(activity.getTime());
  const activityLabel = `Last activity: ${valid ? activity.toLocaleString() : "unknown"}`;
  const swipeable = !!onRowActions;
  const trailing: SwipeAction[] = [];
  const leading: SwipeAction[] = [];
  if (onRowActions) {
    if (isBusy(session)) {
      trailing.push({
        id: "stop",
        label: "Stop",
        icon: <Square aria-hidden className="size-5" />,
        tone: "red",
        onAction: () => onRowActions(session.id, "stop"),
      });
    } else if (!session.archivedAt && !session.readOnly) {
      trailing.push({
        id: "archive",
        label: "Archive",
        icon: <Archive aria-hidden className="size-5" />,
        tone: "red",
        removes: true,
        onAction: () => archiveWithUndo(session),
      });
    }
    trailing.push({
      id: "more",
      label: "More",
      icon: <Ellipsis aria-hidden className="size-5" />,
      tone: "gray",
      onAction: () => onRowActions(session.id, "sheet"),
    });
    if (attention && session.runtime !== "waiting_input") {
      leading.push({
        id: "clear",
        label: "Clear",
        icon: <BellOff aria-hidden className="size-5" />,
        tone: "orange",
        onAction: () => clearNeedsInput(session.id),
      });
    }
    if (!session.readOnly) {
      leading.push({
        id: "rename",
        label: "Rename",
        icon: <Pencil aria-hidden className="size-5" />,
        tone: "blue",
        onAction: () => onRowActions(session.id, "rename"),
      });
    }
  }
  const line = (
    <div className="relative min-w-0">
      {keyBadge && (
        <span
          aria-hidden
          data-testid="row-key-badge"
          className="pointer-events-none absolute top-[9px] left-0.5 z-10 rounded pointer-fine:top-1.5 bg-accent px-1 text-[10px] leading-4 font-semibold text-accent-fg"
        >
          {keyBadge}
        </span>
      )}
      <Link
        {...(swipeable ? press : {})}
        data-testid="session-row"
        data-keyboard-item
        data-keyboard-opens-composer={session.id}
        to={`/code/${encodeURIComponent(session.id)}`}
        state={BACK_STATE}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex min-h-[52px] min-w-0 items-start gap-3 rounded-lg px-2 py-[7px] outline-offset-[-2px] pointer-fine:min-h-11 pointer-fine:py-1",
          selected && rowProps.framed && "bg-accent-tint ring-1 ring-accent/35 ring-inset",
          selected && !rowProps.framed && "bg-surface shadow-xs ring-1 ring-border",
          !selected && "hover:bg-surface-2/70",
          swipeable && cn(LONG_PRESS_CLASS, "pifi-press-row"),
        )}
      >
        <SessionRowContent
          row={row}
          groupBy={groupBy}
          pending={pending}
          badges={badges}
          scopeName={scopeName}
          outsideLabel={outsideLabel}
          waiting={rowProps.waiting.get(session.id) ?? null}
          activity={
            <time
              data-testid="row-activity"
              dateTime={valid ? activity.toISOString() : undefined}
              title={activityLabel}
              className="max-w-16 shrink-0 truncate text-xs text-subtle tabular-nums"
            >
              <span aria-hidden>{shortActivity(at, now)}</span>
              <span className="sr-only">{activityLabel}</span>
            </time>
          }
        />
      </Link>
      {swipeable && (
        <button
          type="button"
          className="sr-only focus:not-sr-only focus:absolute focus:inset-y-1 focus:left-1 focus:z-10 focus:rounded-md focus:bg-surface-2 focus:px-2"
          onClick={() => onRowActions?.(session.id, "sheet")}
        >
          Actions for {row.name.header}
        </button>
      )}
    </div>
  );
  return (
    <li data-flip-id={session.id} className={cn("min-w-0", row.startedDepth === 1 && "ml-4")}>
      {swipeable ? (
        <SwipeRow leading={leading} trailing={trailing} className="rounded-lg">
          {line}
        </SwipeRow>
      ) : (
        line
      )}
    </li>
  );
}

function rowStatusFor(row: NavRow): StatusInfo {
  if (row.bucket === "review") return REVIEW_STATUS;
  if (row.bucket === "failed") return RUNTIME_STATUS.failed;
  return outcomeStatus(row.session) ?? rowStatus(row.session);
}

/** List rows stay calm: only failed and needs input stand out; interrupted reads like stopped. */
function rowStatus(session: Session): StatusInfo {
  const s = sessionRuntimeStatus(session);
  return session.runtime === "interrupted" ? { ...s, tone: "neutral" } : s;
}

/** The phone's session actions sheet: the same list as the session menu, opened by a long-press. */
type RowIntent = "sheet" | "stop" | "rename";

interface RowActionsProps {
  intent: RowIntent;
  /** Changes with every request, so the same request twice runs twice. */
  n: number;
  open: boolean;
  onClose: () => void;
}

function RowActionsHost({ sessionId, ...props }: RowActionsProps & { sessionId: string | null }) {
  const session = useSession(sessionId);
  if (!sessionId || !session) return null;
  return <RowActions key={sessionId} session={session} {...props} />;
}

function RowActions({ session, ...props }: RowActionsProps & { session: Session }) {
  const ctx = useSessionContext(session);
  if (!ctx) return null;
  return <RowActionsSheet ctx={ctx} {...props} />;
}

function RowActionsSheet({
  ctx,
  intent,
  n,
  open,
  onClose,
}: RowActionsProps & { ctx: NonNullable<ReturnType<typeof useSessionContext>> }) {
  const actions = useSessionActions(ctx);
  const latest = useRef(actions);
  latest.current = actions;
  // A swipe action runs its dialog here, where the session's actions and dialogs live.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once per request (n)
  useEffect(() => {
    if (intent === "stop") latest.current.requestStop();
    else if (intent === "rename") latest.current.openRename();
  }, [n]);
  const scopes = useSyncStore((st) => st.scopes);
  const { session } = ctx;
  const name = useSessionName(session);
  const items: (MenuItem | MenuHeading | "separator")[] = [
    ...(actions.canStop
      ? [
          {
            id: "stop",
            label: "Stop",
            icon: <Square className="size-4" />,
            danger: true,
            onSelect: actions.requestStop,
          } satisfies MenuItem,
        ]
      : []),
    ...sessionMenuItems(ctx, actions, Object.values(scopes)),
  ];
  return (
    <>
      <ActionSheet
        open={open}
        onClose={onClose}
        title={name.primary}
        description={name.context ?? undefined}
        label={`Actions for ${name.header}`}
        items={items}
      />
      {actions.dialogs}
    </>
  );
}
