import type { Session } from "@pifi/protocol";
import {
  Activity,
  Archive,
  BellOff,
  BookOpen,
  ChevronDown,
  CircleAlert,
  Ellipsis,
  FolderGit2,
  Laptop,
  MessageCircleQuestion,
  Pencil,
  Plus,
  Search,
  Server,
  Square,
  SquareArrowOutUpRight,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ListDensityContext, useFitDensity } from "../../app/fitDensity";
import { useActivityCount } from "../../app/NavBadge";
import { BACK_STATE } from "../../app/useBackTo";
import { useBreakpoint, useShortViewport } from "../../app/useBreakpoint";
import { ActionSheet } from "../../components/ui/ActionSheet";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { Menu, type MenuHeading, type MenuItem } from "../../components/ui/Menu";
import { PageHeader, TITLE } from "../../components/ui/PageHeader";
import { ProjectAvatar } from "../../components/ui/ProjectAvatar";
import { Reveal } from "../../components/ui/Reveal";
import { Screen, ScreenTop } from "../../components/ui/Screen";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { type SwipeAction, SwipeRow } from "../../components/ui/SwipeRow";
import { EmptyState, ErrorState, ListLoading } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { LONG_PRESS_CLASS, useLongPress } from "../../lib/useLongPress";
import { useSession, type useSessionBadges, useSyncStore } from "../../sync/store";
import { openInClient } from "../clients/OpenInClient";
import { githubRepository } from "../discovery/model";
import type { Waiting } from "../families/familyWaiting";
import { FeedSections } from "../feeds/FeedRows";
import { useNavState } from "../keymap/navState";
import { useAltHeld } from "../keymap/overlays";
import { isMac } from "../keymap/platform";
import { publishSessionOrder, useSessionOrder } from "../keymap/sessionOrder";
import { emptyScopeState, scopeOptionLabel } from "../scopes/describe";
import { ScopeDialog } from "../scopes/ScopeDialog";
import { runLocationOptions, sameWhere } from "../scopes/where";
import { AdapterSlot } from "./AdapterSlots";
import { sessionMenuItems } from "./ConversationHeader";
import { useSessionContext } from "./hooks";
import {
  isBusy,
  isLive,
  type NavOutside,
  type NavRow,
  type NavSection,
  navOutsideRow,
  sessionNameTooltip,
} from "./model";
import { useSessionName } from "./place";
import { archiveWithUndo, clearNeedsInput } from "./rowActions";
import { useSessionActions } from "./SessionActions";
import { HOME_SECTIONS, type HomeRow, homeHref } from "./sessionHome";
import { describeSessionRow, emptyListTitle, shortActivity } from "./sessionListPresentation";
import { useSessionListModel } from "./useSessionListModel";

export interface NavigatorProps {
  selectedId: string | null;
  onNewSession: (projectId?: string) => void;
  onBrowseRepository: (projectId: string) => void;
  /** "pane" for the desktop navigator, "screen" for the mobile session list. */
  variant: "pane" | "screen";
  className?: string;
  style?: CSSProperties;
}

/** Sessions, by what they need from you: Needs you, Working, Recent. */
export function Navigator({
  selectedId,
  onNewSession,
  onBrowseRepository,
  variant,
  className,
  style,
}: NavigatorProps) {
  const screen = variant === "screen";
  // A phone on its side keeps the search behind a button, as a phone does.
  const short = useShortViewport();
  const breakpoint = useBreakpoint();
  const tuckSearch = screen || short;
  const model = useSessionListModel(screen ? "sessionList" : "navigator", selectedId);
  const {
    setPrefs,
    prefs,
    hydrated,
    projects,
    workspaces,
    sessions,
    hostsMap,
    scopes,
    describeScope,
    setSelectedScopeId,
    setWhere,
    where,
    scope,
    hosts,
    projectList,
    archived,
    list,
    counts,
    latestNeedsInput,
    hiddenNeeds,
    orderIds,
    scopeName,
    whereName,
    canStart,
    ready,
    outsideLabel,
    badges,
    pending,
    waiting,
    external,
  } = model;
  const activityCount = useActivityCount();
  const listRef = useRef<HTMLDivElement>(null);
  const fit = useFitDensity(() => (listRef.current ? [listRef.current] : []), {
    locked: prefs.query !== "",
  });
  const [editingScope, setEditingScope] = useState<string | "new" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    if (!screen && prefs.filter !== "archived") publishSessionOrder(orderIds);
  }, [orderIds, screen, prefs.filter]);
  const navigate = useNavigate();

  const selectedSession = selectedId ? sessions[selectedId] : undefined;
  const selectedProjectId =
    selectedSession?.projectId ??
    (selectedSession?.workspaceId ? workspaces[selectedSession.workspaceId]?.projectId : undefined);
  const project = selectedProjectId ? projects[selectedProjectId] : undefined;
  const locations = runLocationOptions(hostsMap, sessions);
  const filterName = [whereName ?? "All hosts", scopeName].filter(Boolean).join(" · ");
  const show = (filter: typeof prefs.filter, label: string): MenuItem => ({
    id: `show-${filter}`,
    label,
    kind: "radio",
    checked: prefs.filter === filter,
    onSelect: () => setPrefs({ ...prefs, filter }),
  });
  const menuItems: (MenuItem | MenuHeading | "separator")[] = [
    { id: "host-heading", heading: "Host" },
    {
      id: "host-all",
      label: "All hosts",
      kind: "radio",
      checked: !where,
      onSelect: () => setWhere(null),
    },
    ...[...locations.hosts, ...locations.clients].map(
      (choice): MenuItem => ({
        id: `host-${JSON.stringify(choice.where)}`,
        label: choice.label,
        kind: "radio",
        checked: !!where && sameWhere(where, choice.where),
        onSelect: () => setWhere(choice.where),
      }),
    ),
    "separator",
    { id: "scope-heading", heading: "Scope" },
    {
      id: "scope-all",
      label: "All sessions",
      kind: "radio",
      checked: !scope,
      onSelect: () => setSelectedScopeId(null),
    },
    ...Object.values(scopes).map(
      (v): MenuItem => ({
        id: `scope-${v.id}`,
        label: scopeOptionLabel(v),
        kind: "radio",
        checked: scope?.id === v.id,
        onSelect: () => setSelectedScopeId(v.id),
      }),
    ),
    ...(scope
      ? [
          {
            id: "scope-edit",
            label: "Edit scope…",
            hint: describeScope(scope),
            onSelect: () => setEditingScope(scope.id),
          },
          {
            id: "open-scope-in",
            label: "Open scope in…",
            icon: <SquareArrowOutUpRight aria-hidden className="size-4" />,
            onSelect: () => openInClient({ kind: "scope", id: scope.id }, scope.name),
          },
        ]
      : []),
    { id: "scope-new", label: "New scope…", onSelect: () => setEditingScope("new") },
    "separator",
    { id: "show-heading", heading: "Show" },
    show("active", "All sessions"),
    show("attention", "Needs you"),
    show("archived", "Archived"),
    {
      id: "subagents",
      label: "Show subagents",
      kind: "checkbox",
      checked: prefs.showSubagents,
      onSelect: () => setPrefs({ ...prefs, showSubagents: !prefs.showSubagents }),
    },
  ];
  if (latestNeedsInput) {
    menuItems.push("separator", {
      id: "needs-input-jump",
      label: "Open what has waited longest",
      icon: <MessageCircleQuestion aria-hidden className="size-4" />,
      onSelect: () =>
        navigate(`/code/${encodeURIComponent(latestNeedsInput)}`, { state: BACK_STATE }),
    });
  }
  if (project) {
    menuItems.push(
      "separator",
      { id: "project-heading", heading: project.name },
      {
        id: "project-new",
        label: `New session in ${project.name}`,
        icon: <Plus aria-hidden className="size-4" />,
        onSelect: () => onNewSession(project.id),
      },
      {
        id: "project-open",
        label: `Open all of ${project.name} in…`,
        icon: <SquareArrowOutUpRight aria-hidden className="size-4" />,
        onSelect: () => openInClient({ kind: "project", id: project.id }, project.name),
      },
    );
    if (githubRepository(project))
      menuItems.push({
        id: "project-browse",
        label: "Browse repository issues",
        icon: <BookOpen aria-hidden className="size-4" />,
        onSelect: () => onBrowseRepository(project.id),
      });
  }

  const searchShown = !tuckSearch || searchOpen || prefs.query !== "";
  const resetFilters = () => {
    model.clearFilters();
    setSearchOpen(false);
  };
  const [rowActions, setRowActions] = useState<{
    id: string;
    open: boolean;
    intent: RowIntent;
    n: number;
  }>({ id: "", open: false, intent: "sheet", n: 0 });
  const rowProps: RowProps = {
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
  const empty = list.rows.length === 0 && list.sections.length === 0;
  const filtered = !!prefs.query || !!where || !!scope || prefs.filter !== "active";
  let body: ReactNode;
  if (!hydrated) {
    body = <ListLoading label="Loading sessions…" />;
  } else if (hosts.length === 0 && empty) {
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
  } else if (projectList.length === 0 && empty) {
    body = (
      <EmptyState
        icon={<FolderGit2 className="size-8" />}
        title="No active projects"
        description="Connect GitHub in Settings to see the repositories you share."
        action={{ label: "Open Projects", to: "/settings/projects" }}
      />
    );
  } else if (prefs.filter === "archived" && archived.loading && !counts.archived) {
    body = <ListLoading label="Loading archived sessions…" />;
  } else if (prefs.filter === "archived" && archived.error && !counts.archived) {
    body = <ErrorState compact title="Could not load archived sessions" error={archived.error} />;
  } else if (!counts[prefs.filter] && external.length === 0) {
    const kept = navOutsideRow(list);
    const title = emptyListTitle({
      filter: prefs.filter,
      query: prefs.query,
      whereName,
      scopeName,
    });
    const reset = { label: "Reset filters", onClick: resetFilters };
    body = (
      <>
        {scope && !prefs.query && !where ? (
          <EmptyState
            {...emptyScopeState(scope, {
              filter: prefs.filter,
              source: describeScope(scope),
              origin: window.location.host,
            })}
            action={{ label: "New session", onClick: () => onNewSession() }}
            secondaryAction={reset}
          />
        ) : filtered ? (
          <EmptyState title={title} description={`Showing ${filterName}.`} action={reset} />
        ) : (
          <EmptyState
            title={title}
            description="Start a session in one of your projects."
            action={{ label: "New session", onClick: () => onNewSession() }}
          />
        )}
        {kept && (
          <ul aria-label="Open session" className="min-w-0 pb-2">
            <SessionRow row={kept} {...rowProps} />
          </ul>
        )}
      </>
    );
  } else if (prefs.filter === "archived") {
    body = (
      <ul aria-label="Archived sessions" className={LIST}>
        {list.rows.map((row) => (
          <SessionRow key={row.session.id} row={row} {...rowProps} />
        ))}
      </ul>
    );
  } else {
    body = (
      <div className="flex min-w-0 flex-col gap-4 pb-4">
        {list.sections.map((section) => (
          <SessionSection key={section.key} section={section} {...rowProps} />
        ))}
      </div>
    );
  }

  const filterMenu = (
    <div data-testid="session-filters" className="flex min-w-0 flex-wrap items-center gap-x-2 pb-1">
      <Menu
        label="Host and scope"
        items={menuItems}
        align="start"
        floating
        // A long name ends in an ellipsis instead of running past a narrow list.
        className="max-w-full"
        trigger={(p) => (
          <button
            {...p}
            type="button"
            data-testid="host-filter"
            aria-label={`Host and scope: ${filterName}`}
            className="tap inline-flex h-11 max-w-full min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-sm font-medium text-muted hover:bg-surface-2 hover:text-text pointer-fine:h-8"
          >
            <Laptop aria-hidden className="size-4 shrink-0" />
            <span className="truncate">
              {prefs.filter === "active"
                ? filterName
                : `${filterName} · ${prefs.filter === "archived" ? "Archived" : "Needs you"}`}
            </span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0" />
          </button>
        )}
      />
      {hiddenNeeds > 0 && (
        <button
          type="button"
          data-testid="show-all-hosts"
          onClick={() => setWhere(null)}
          className="tap inline-flex min-h-8 items-center gap-1 text-xs font-medium text-warning hover:underline"
        >
          <CircleAlert aria-hidden className="size-3.5" />
          Show all hosts ({hiddenNeeds} {hiddenNeeds === 1 ? "needs" : "need"} you)
        </button>
      )}
    </div>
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
  const search =
    tuckSearch && ready && searchShown
      ? { field: searchField, onCancel: closeSearch, cancelTestId: "toggle-search" }
      : null;
  const scopeDialog = (
    <ScopeDialog
      editing={editingScope}
      onClose={() => setEditingScope(null)}
      onSaved={(id) => setSelectedScopeId(id)}
    />
  );
  const startTitle =
    hydrated && hosts.length === 0
      ? "Connect a host to start sessions"
      : hydrated && projectList.length === 0
        ? "Connect GitHub to start project sessions"
        : "New session";
  const listBody = (
    <ListDensityContext.Provider value={fit.density}>
      {screen && <ScreenTop />}
      <div className={cn(screen && "pt-1")}>
        {activityCount > 0 && prefs.filter !== "archived" && (
          <Link
            to="/attention"
            state={BACK_STATE}
            data-testid="activity-row"
            data-keyboard-item
            className="mb-2 flex min-h-11 items-center gap-3 border-b border-border px-4 text-sm outline-offset-[-2px] hover:bg-surface-2/70"
          >
            <Activity aria-hidden className="size-4 shrink-0 text-warning" />
            <span className="min-w-0 flex-1 truncate font-medium">Activity</span>
            <span className="shrink-0 text-xs text-muted">{activityCount} outstanding</span>
          </Link>
        )}
        {body}
        <FeedSections sections={external} />
      </div>
      {prefs.filter === "archived" && archived.more && (
        <div className="flex justify-center pb-4">
          <Button variant="ghost" size="sm" busy={archived.loading} onClick={archived.loadMore}>
            Load older
          </Button>
        </div>
      )}
      <div data-fit-end="" aria-hidden />
    </ListDensityContext.Provider>
  );
  const rowActionsHost = (
    <RowActionsHost
      sessionId={rowActions.id || null}
      intent={rowActions.intent}
      n={rowActions.n}
      open={rowActions.open}
      onClose={() => setRowActions((r) => ({ ...r, open: false }))}
    />
  );
  const searchButton = () => setSearchOpen(true);

  if (screen) {
    return (
      <Screen
        scroll="content"
        largeTitle
        title="Sessions"
        titleText="Sessions"
        testId="navigator"
        actions={
          // While the search is open, its field and Cancel stand in for this button.
          ready && !searchShown
            ? [
                {
                  id: "search",
                  label: "Search sessions",
                  icon: <Search aria-hidden className="size-5" />,
                  symbol: "magnifyingglass",
                  testId: "toggle-search",
                  ariaExpanded: false,
                  onPress: searchButton,
                },
              ]
            : []
        }
        primaryAction={{
          label: "New session",
          icon: <Plus aria-hidden className="size-7" />,
          symbol: "plus",
          testId: "new-session",
          disabled: !canStart,
          title: startTitle,
          onPress: () => onNewSession(),
        }}
        search={search}
        subheader={
          <div data-testid="navigator-header" className="px-screen">
            {ready && filterMenu}
          </div>
        }
      >
        <nav
          data-keyboard-scope
          data-keyboard-default
          data-keyboard-pane
          tabIndex={-1}
          aria-label="Sessions"
          style={style}
          className={cn("absolute inset-0 flex min-h-0 min-w-0 flex-col bg-bg", className)}
        >
          {scopeDialog}
          <AdapterSlot sessionId={selectedId} placement="sidebar.header" />
          <div
            ref={listRef}
            data-scroll-root
            data-screen-scroll
            data-list-density={fit.density}
            data-density-animate={fit.animate ? "" : undefined}
            className="@container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg pb-[var(--shell-bottom,0px)]"
          >
            {listBody}
          </div>
          {rowActionsHost}
          <AdapterSlot sessionId={selectedId} placement="sidebar.footer" />
        </nav>
      </Screen>
    );
  }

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
          title={<h2 className={cn(TITLE, "min-w-0 flex-1 truncate")}>Sessions</h2>}
          actions={
            <>
              {tuckSearch && ready && (
                <IconButton
                  data-testid="toggle-search"
                  label="Search sessions"
                  aria-expanded={false}
                  className="size-11 pointer-fine:size-9"
                  icon={<Search aria-hidden className="size-5" />}
                  onClick={searchButton}
                />
              )}
              <button
                type="button"
                data-testid="new-session"
                aria-label="New session"
                className="tap inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-55 pointer-fine:size-8"
                onClick={() => onNewSession()}
                disabled={!canStart}
                title={startTitle}
              >
                <Plus aria-hidden className="size-5" />
              </button>
            </>
          }
          search={search}
        >
          {!tuckSearch && ready && <div className="flex pb-1">{searchField}</div>}
          {ready && filterMenu}
        </PageHeader>
        {scopeDialog}
      </div>
      <AdapterSlot sessionId={selectedId} placement="sidebar.header" />
      <div
        ref={listRef}
        data-scroll-root
        data-list-density={fit.density}
        data-density-animate={fit.animate ? "" : undefined}
        className="@container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg pt-1"
      >
        {listBody}
      </div>
      {rowActionsHost}
      <AdapterSlot sessionId={selectedId} placement="sidebar.footer" />
    </nav>
  );
}

/** Flat rows parted by rules. */
const LIST = "flex min-w-0 flex-col divide-y divide-border";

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

const NO_BADGES: ReturnType<typeof useSessionBadges>[string] = [];

function SessionSection({ section, ...rowProps }: RowProps & { section: NavSection }) {
  const headingId = useId();
  const needs = section.key === HOME_SECTIONS.needs.key;
  return (
    <section data-testid="session-group" aria-labelledby={headingId} className="min-w-0">
      <h3
        id={headingId}
        className={cn(
          "flex items-center gap-1.5 px-4 pt-1 pb-1 text-xs font-semibold",
          needs ? "text-warning" : "text-subtle",
        )}
      >
        {needs && <CircleAlert aria-hidden className="size-3.5" />}
        {section.label}
      </h3>
      <ul aria-labelledby={headingId} className={LIST}>
        {section.rows.map((row) => (
          <SessionRow key={row.session.id} row={row} {...rowProps} />
        ))}
      </ul>
    </section>
  );
}

function SessionRowContent({
  row,
  pending,
  badges,
  scopeName,
  outsideLabel,
  activity,
  waiting,
}: {
  row: NavRow;
  pending: string | null;
  badges: typeof NO_BADGES;
  /** The replies this session waits on, with the sessions that owe them. */
  waiting: Waiting | null;
  scopeName: string | null;
  outsideLabel: RowProps["outsideLabel"];
  /** The last-activity time, beside the title. */
  activity: ReactNode;
}) {
  const view = describeSessionRow(row, {
    groupBy: "status",
    pending,
    waiting,
    badges,
    scopeName,
    outsideLabel,
    now: new Date(0),
  });
  const { status, title, meta, preview, showPreview, previewOnLine2, previewTone } = view;
  const { wait, host } = row as Partial<HomeRow>;
  const warn = previewTone === "warning";
  const previewText = (
    <span
      data-testid="row-preview"
      className={cn("block min-w-0 truncate", warn && "text-warning")}
      title={preview ?? undefined}
    >
      {preview}
    </span>
  );
  return (
    <span className="flex min-w-0 flex-1 items-start gap-3">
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
            className={cn(
              "min-w-0 flex-1 text-callout leading-5 font-semibold pointer-fine:text-sm phone:text-subhead",
              wait?.question ? "line-clamp-2 break-words" : "truncate",
            )}
            title={wait?.question ?? sessionNameTooltip(row.name, row.session.title)}
          >
            {title}
          </span>
          {activity}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted">
          {view.avatar && <ProjectAvatar name={view.avatar} />}
          <span
            className={cn(
              "min-w-0 flex-1",
              wait?.question ? "line-clamp-2 break-words" : "truncate",
            )}
            title={meta || undefined}
          >
            {[meta, !wait?.question && !wait?.local && view.showWhere ? host : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {view.pills.map((pill, i) => (
            <span
              // A session may carry several badges of its own.
              // biome-ignore lint/suspicious/noArrayIndexKey: the pills have no other identity
              key={`${pill.id}:${i}`}
              data-testid={`row-${pill.id}`}
              title={pill.title}
              className={cn(
                "max-w-[35%] shrink-0 truncate rounded bg-surface-2 px-1.5",
                pill.tone && BADGE_TONE[pill.tone as keyof typeof BADGE_TONE],
              )}
            >
              {pill.text}
            </span>
          ))}
        </span>
        {showPreview &&
          (previewOnLine2 ? (
            <span className="pt-0.5 text-xs leading-4 text-muted">{previewText}</span>
          ) : (
            <Reveal as="span" at={["standard", "comfortable"]} className="pt-0.5">
              <span className="text-xs leading-4 text-muted">{previewText}</span>
            </Reveal>
          ))}
      </span>
    </span>
  );
}

function SessionRow({
  row,
  ...rowProps
}: RowProps & {
  row: NavRow;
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
          className="pointer-events-none absolute top-[9px] left-0.5 z-10 rounded pointer-fine:top-1.5 bg-accent px-1 text-caption leading-4 font-semibold text-accent-fg"
        >
          {keyBadge}
        </span>
      )}
      <Link
        {...(swipeable ? press : {})}
        data-testid="session-row"
        data-keyboard-item
        data-keyboard-opens-composer={session.id}
        to={homeHref(row)}
        state={BACK_STATE}
        // A committed open (click, Enter; never a hover) starts the transcript's read with the
        // route change instead of after it.
        onClickCapture={(e) => {
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
            useSyncStore.getState().warmTranscript(session.id);
        }}
        aria-current={selected ? "page" : undefined}
        className={cn(
          // A phone centres a one-line row; the wide list keeps it at the top. The row runs from
          // edge to edge, so its tint does too: only a started session's content is indented.
          "flex min-h-[52px] min-w-0 items-start px-4 py-[7px] outline-offset-[-2px] pointer-fine:min-h-11 pointer-fine:py-1 phone:items-center",
          row.startedDepth === 1 && "pl-8",
          selected && rowProps.framed && "bg-[var(--workspace-selection)] text-text",
          selected && !rowProps.framed && "bg-surface-2",
          !selected && "hover:bg-surface-2/70",
          swipeable && cn(LONG_PRESS_CLASS, "pifi-press-row"),
        )}
      >
        <SessionRowContent
          row={row}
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
    <li data-flip-id={session.id} className="min-w-0">
      {swipeable ? (
        <SwipeRow leading={leading} trailing={trailing}>
          {line}
        </SwipeRow>
      ) : (
        line
      )}
    </li>
  );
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
