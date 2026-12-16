import {
  Compass,
  Ellipsis,
  Keyboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  TriangleAlert,
} from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { Menu } from "../components/ui/Menu";
import { Spinner } from "../components/ui/Spinner";
import { statusInfo } from "../components/ui/StatusChip";
import { ApiMismatchBanner, ReconnectingBanner } from "../components/ui/states";
import { Toaster } from "../components/ui/Toast";
import { OpenInClientDialog } from "../features/clients/OpenInClient";
import { useConfigStatus } from "../features/config/useConfigStatus";
import { AskCorner, useAskDock } from "../features/desk/AskCorner";
import { HintsOverlay } from "../features/keymap/HintsOverlay";
import { KeyboardHelp } from "../features/keymap/KeyboardHelp";
import { LeaderMenu } from "../features/keymap/LeaderMenu";
import { useKeymapRuntime } from "../features/keymap/useKeymapRuntime";
import { CommandPalette } from "../features/palette/CommandPalette";
import { usePalette } from "../features/palette/registry";
import { cn } from "../lib/cn";
import { lockAxis, SLOP } from "../lib/gestures";
import { usePrefs } from "../prefs";
import { isIos, isStandalone } from "../push";
import { syncClient } from "../sync/client";
import { useNoticeCounts } from "../sync/notices";
import {
  useApiMismatch,
  useAttentionCount,
  useConnectionState,
  useStaleSince,
  useSyncStore,
} from "../sync/store";
import { ASK_LABEL } from "./ask";
import { useChrome } from "./chrome";
import { NavBadge } from "./NavBadge";
import { isActive, useNavLayout } from "./navigation";
import { useActiveScheme, useSchemeTheme, useSystemDark } from "./theme";
import { THEMES, toggledMode } from "./themeRegistry";
import { useAppBadge } from "./useAppBadge";
import { useBreakpoint, useShortViewport } from "./useBreakpoint";
import { useComposingWithKeyboard } from "./useComposing";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

const MORE = { to: "/more", label: "More", icon: Ellipsis };

/** Re-tapping the current tab scrolls its list to the top. */
function scrollToTop(): void {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const behavior = reduced ? "auto" : "smooth";
  document.getElementById("main")?.scrollTo({ top: 0, behavior });
  for (const el of document.querySelectorAll<HTMLElement>("[data-scroll-root]")) {
    el.scrollTo({ top: 0, behavior });
  }
}

/** One line when pifi.yaml has an error: the last good configuration stays in force. */
export function ConfigErrorBanner() {
  const { status } = useConfigStatus();
  if (status.state !== "error") return null;
  return (
    <div
      role="alert"
      data-testid="config-error-banner"
      className="flex items-center gap-2 border-b border-border bg-danger-soft px-3 py-1.5 text-xs"
    >
      <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-danger" />
      <span className="min-w-0 flex-1">
        pifi.yaml has an error; the last good configuration stays in force.
      </span>
      <Link to="/settings/configuration" className="shrink-0 font-medium text-accent">
        Settings › Configuration
      </Link>
    </div>
  );
}

/**
 * App frame: a 64 px global rail that pushes the content aside when expanded to 200 px at
 * >= 768 px; a bottom nav below 768 px that hides while composing with the on-screen keyboard.
 */
export function AppShell() {
  const bp = useBreakpoint();
  const connState = useConnectionState();
  const apiMismatch = useApiMismatch();
  const staleSince = useStaleSince();
  const mobile = bp === "mobile";
  const { pathname } = useLocation();
  // Pages sit on an inset sheet; the session view draws its own (CodeDesktop).
  const canvas = !mobile && !pathname.startsWith("/code");
  useKeymapRuntime();
  const navigate = useNavigate();
  const openNotice = useCallback((url: string) => navigate(url), [navigate]);
  useAppBadge(openNotice);
  useEdgeSwipeBack(mobile && isIos() && isStandalone());
  return (
    <div
      className={cn(
        "flex h-dvh min-h-0 w-full min-w-0 overflow-hidden",
        // A phone on its side reports a safe area on both sides (the sensor housing is on either
        // one): the rail keeps clear of the left one, the content of the right one. The inset takes
        // the place of the content's own margin instead of adding to it.
        mobile ? "flex-col" : "flex-row pr-[max(0px,calc(var(--safe-right)-0.5rem))]",
      )}
    >
      <a
        href="#main"
        className="sr-only z-[70] rounded bg-surface px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      {!mobile && <Rail />}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <ApiMismatchBanner mismatch={apiMismatch} />
        <ConfigErrorBanner />
        <ReconnectingBanner
          state={connState}
          lastSyncedAt={staleSince}
          onRetry={() => syncClient.reconnectNow()}
        />
        <main
          id="main"
          tabIndex={-1}
          className={cn(
            "relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none",
            canvas &&
              "pifi-canvas my-2 mr-2 rounded-xl border border-border shadow-xs short:mt-1.5 short:mb-[max(0.375rem,calc(var(--safe-bottom)-0.375rem))]",
          )}
          style={{ paddingBottom: mobile ? "var(--shell-bottom, 0px)" : undefined }}
        >
          <ScrollReset />
          <Outlet />
        </main>
        <AskCorner />
        <OpenInClientDialog />
        {mobile && <BottomNav />}
      </div>
      <CommandPalette />
      <KeyboardHelp />
      <LeaderMenu />
      <HintsOverlay />
      <Toaster />
    </div>
  );
}

const BOARD_FAMILY = /^\/(board|tasks)(\/|$)/;

/**
 * Resets the shared scroller on a new page (not on ?query changes). Rendered before <Outlet/>
 * so it runs before views that restore their own position; the board manages its own.
 */
function ScrollReset() {
  const { pathname } = useLocation();
  const prev = useRef(pathname);
  useLayoutEffect(() => {
    const from = prev.current;
    prev.current = pathname;
    if (from === pathname) return;
    if (BOARD_FAMILY.test(from) && BOARD_FAMILY.test(pathname)) return;
    const el = document.getElementById("main");
    if (el) el.scrollTop = 0;
  }, [pathname]);
  return null;
}

/**
 * Flips between the light and dark theme. Right-click (or the context-menu key, or a long press)
 * picks which theme the current appearance uses, like the OS and editor theme switchers do.
 */
function ThemeToggle({ expanded }: { expanded: boolean }) {
  const scheme = useActiveScheme();
  const systemDark = useSystemDark();
  const current = useSchemeTheme(scheme);
  const setPref = usePrefs((s) => s.set);
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const label = scheme === "dark" ? "Light theme" : "Dark theme";
  const Icon = scheme === "dark" ? Sun : Moon;
  const key = scheme === "dark" ? "darkTheme" : "lightTheme";
  return (
    <Menu
      label={`${scheme === "dark" ? "Dark" : "Light"} themes`}
      side="top"
      align="start"
      className="w-full"
      floating
      open={menu}
      onOpenChange={setMenu}
      items={[
        { id: "heading", heading: `${scheme === "dark" ? "Dark" : "Light"} theme` },
        ...THEMES.filter((t) => t.scheme === scheme).map((t) => ({
          id: t.id,
          label: t.label,
          kind: "radio" as const,
          checked: t.id === current.id,
          onSelect: () => setPref(key, t.id),
        })),
        "separator",
        {
          id: "settings",
          label: "Appearance settings…",
          onSelect: () => navigate("/settings/device"),
        },
      ]}
      trigger={(p) => (
        <button
          ref={p.ref}
          onKeyDown={p.onKeyDown}
          type="button"
          aria-label={`Switch to ${label.toLowerCase()}`}
          aria-haspopup="menu"
          aria-expanded={p["aria-expanded"]}
          aria-controls={p["aria-controls"]}
          title={`Switch to ${label.toLowerCase()} (right-click to choose the ${scheme} theme)`}
          onClick={() => setPref("themeMode", toggledMode(scheme, systemDark))}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(true);
          }}
          className="tap flex h-11 w-full items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
          data-testid="theme-toggle"
        >
          <Icon aria-hidden className="size-5 shrink-0" />
          <span className={cn("min-w-0 flex-1 truncate text-left", !expanded && "sr-only")}>
            {label}
          </span>
        </button>
      )}
    />
  );
}

function Rail() {
  const savedExpanded = usePrefs((s) => s.railExpanded);
  const short = useShortViewport();
  const expanded = savedExpanded && !short;
  const setPref = usePrefs((s) => s.set);
  const { pathname } = useLocation();
  const nav = useNavLayout();
  const connState = useConnectionState();
  const conn = statusInfo({ kind: "connection", value: connState });
  const ConnIcon = conn.icon;
  const deskUnread = useSyncStore((st) =>
    Object.values(st.sessions).some(
      (x) => x.role === "overseer" && !x.archivedAt && !!x.unreadSince,
    ),
  );
  // The Desk is an actor, not a view of your work: it sits apart, above the destinations.
  const desk = nav.all.find((d) => d.id === "ask");
  const railItem = (d: (typeof nav.all)[number]) => {
    const active = isActive(d, pathname);
    const Icon = d.icon;
    return (
      <li key={d.to}>
        <Link
          to={d.to}
          data-keyboard-item
          title={expanded ? undefined : d.label}
          aria-current={active ? "page" : undefined}
          className={cn(
            "tap relative flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium",
            active
              ? "bg-surface text-text shadow-xs ring-1 ring-border"
              : "text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          <Icon aria-hidden className="size-5 shrink-0" />
          <span
            className={cn(
              "pifi-motion min-w-0 flex-1 truncate transition-opacity duration-200",
              expanded ? "opacity-100" : "opacity-0",
            )}
          >
            {d.label}
          </span>
          {d.badge && (
            <NavBadge
              kind={d.badge}
              compact={!expanded}
              className={expanded ? "" : "absolute -top-0.5 right-0"}
            />
          )}
          {d.id === "ask" && deskUnread && (
            <span
              role="img"
              aria-label="Ask PiFi has news"
              className="absolute top-2 right-2 size-2 rounded-full bg-accent"
            />
          )}
        </Link>
      </li>
    );
  };

  return (
    <div
      className="pifi-motion relative z-30 shrink-0 transition-[width] duration-200 ease-out"
      style={{
        width: `calc(${expanded ? "var(--rail-expanded-width)" : "var(--rail-width)"} + max(0px, var(--safe-left) - 0.5rem))`,
      }}
    >
      {/* Too short for every item (a phone on its side), it scrolls instead of cutting the end off. */}
      <nav
        aria-label="Primary"
        data-keyboard-scope
        tabIndex={-1}
        data-testid="rail"
        className="flex h-full w-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-bg pl-[max(0px,calc(var(--safe-left)-0.5rem))] [scrollbar-width:none] safe-pt safe-pb [&::-webkit-scrollbar]:hidden"
      >
        <div
          className="flex h-14 shrink-0 items-center gap-2 px-3.5 short:hidden"
          aria-hidden={!expanded}
        >
          <img src="/icon.svg" alt="" className="size-9 shrink-0 rounded-lg" />
          <span
            className={cn(
              "pifi-motion min-w-0 truncate font-semibold transition-opacity duration-200",
              expanded ? "opacity-100" : "opacity-0",
            )}
          >
            PiFi
          </span>
        </div>
        {desk && (
          <>
            <ul className="flex flex-col gap-1 px-2 pt-2 short:pt-1.5">{railItem(desk)}</ul>
            <hr className="mx-3 my-1 border-border" />
          </>
        )}
        <ul className="flex flex-1 flex-col gap-1 px-2 py-2 short:gap-0.5 short:py-1">
          {nav.all.filter((d) => d.id !== "ask").map(railItem)}
        </ul>
        <div className="flex flex-col gap-1 px-2 py-2 short:gap-0.5 short:py-1">
          <ThemeToggle expanded={expanded} />
          <button
            type="button"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={() => usePalette.getState().setHelpOpen(true)}
            className="tap flex h-11 items-center pointer-coarse:short:hidden gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
          >
            <Keyboard aria-hidden className="size-5 shrink-0" />
            <span className={cn("min-w-0 flex-1 truncate", !expanded && "sr-only")}>
              Keyboard shortcuts (?)
            </span>
          </button>
          <Link
            to="/settings/hosts"
            aria-label={`Connection: ${conn.label}. Open hosts`}
            title={`Connection: ${conn.label}`}
            className="tap flex h-11 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
          >
            <span className="flex size-5 shrink-0 items-center justify-center">
              {conn.spin ? (
                <Spinner
                  className={cn(
                    "size-4",
                    conn.tone === "warning" && "text-warning",
                    conn.tone === "info" && "text-info",
                  )}
                />
              ) : (
                <ConnIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    conn.tone === "success" && "text-success",
                    conn.tone === "warning" && "text-warning",
                    conn.tone === "danger" && "text-danger",
                  )}
                />
              )}
            </span>
            <span
              className={cn(
                "pifi-motion min-w-0 truncate transition-opacity duration-200",
                expanded ? "opacity-100" : "opacity-0",
              )}
            >
              {conn.label}
            </span>
          </Link>
          <button
            type="button"
            className="tap flex h-11 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text short:hidden"
            aria-expanded={expanded}
            aria-label={expanded ? "Collapse navigation labels" : "Expand navigation labels"}
            title={expanded ? "Collapse" : "Expand"}
            onClick={() => setPref("railExpanded", !expanded)}
          >
            {expanded ? (
              <PanelLeftClose aria-hidden className="size-5 shrink-0" />
            ) : (
              <PanelLeftOpen aria-hidden className="size-5 shrink-0" />
            )}
            <span
              className={cn(
                "pifi-motion min-w-0 truncate transition-opacity duration-200",
                expanded ? "opacity-100" : "opacity-0",
              )}
            >
              Collapse
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}

function BottomNav() {
  const { pathname } = useLocation();
  const attentionCount = useAttentionCount();
  const counts = useNoticeCounts();
  const composing = useComposingWithKeyboard();
  const hiddenByView = useChrome((s) => s.hideBottomNav > 0);
  const nav = useNavLayout();
  const ask = useAskDock();
  const hidden = composing || hiddenByView;
  // Lists pad their end by this much so the floating bar never covers their last row.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--shell-bottom",
      hidden ? "0px" : "calc(var(--tabbar-space) + var(--safe-bottom))",
    );
    return () => {
      document.documentElement.style.removeProperty("--shell-bottom");
    };
  }, [hidden]);
  // The filled pill behind the current tab slides to the next one instead of jumping.
  const list = useRef<HTMLUListElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the tab, the tabs or the badge change
  useLayoutEffect(() => {
    const root = list.current;
    const el = thumb.current;
    if (!root || !el) {
      placed.current = false;
      return;
    }
    const place = () => {
      // A scrub lights the tab under the pill; the route has caught up, so the classes take over.
      for (const a of root.querySelectorAll<HTMLElement>("[data-lit]")) delete a.dataset.lit;
      const cur = root.querySelector<HTMLElement>('[aria-current="page"]');
      el.style.transition = placed.current
        ? "transform 260ms cubic-bezier(0.2, 0.9, 0.25, 1), width 260ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 160ms"
        : "none";
      el.style.opacity = cur ? "1" : "0";
      if (!cur) return;
      el.style.transform = `translateX(${cur.offsetLeft}px)`;
      el.style.width = `${cur.offsetWidth}px`;
      placed.current = true;
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(root);
    return () => ro.disconnect();
  }, [pathname, hidden, nav.bar.length, attentionCount, counts.waiting, counts.done]);
  const items = [
    ...nav.bar,
    {
      ...MORE,
      id: "more",
      // A page moved under More still shows its count here.
      badge: nav.more.find((m) => m.badge)?.badge,
      match: ["/more", ...nav.more.flatMap((m) => m.match)],
    },
  ];
  const targets = useRef<string[]>([]);
  targets.current = items.map((d) => d.to);
  useTabBarScrub(list, thumb, targets, hidden);
  if (hidden) return null;
  return (
    <nav
      aria-label="Primary"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex items-center justify-center gap-2 bg-linear-to-t from-bg/95 to-bg/0 pt-4 safe-pb-2"
    >
      <ul
        ref={list}
        data-testid="tab-bar"
        className="pointer-events-auto relative flex touch-none items-center gap-0.5 rounded-full border border-border-strong bg-surface-2/90 p-1 shadow-pop backdrop-blur-md"
      >
        <span
          ref={thumb}
          aria-hidden
          className="pifi-motion pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-text opacity-0"
        />
        {items.map((d) => {
          const active = isActive(d, pathname);
          const Icon = d.icon;
          return (
            <li key={d.to}>
              <Link
                to={d.to}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (pathname === d.to) {
                    e.preventDefault();
                    scrollToTop();
                  }
                }}
                className={cn(
                  "relative flex h-11 min-w-12 items-center justify-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors data-[lit=0]:text-muted data-[lit=1]:text-bg",
                  active ? "text-bg" : "text-muted",
                )}
              >
                <Icon aria-hidden className="size-5 shrink-0" />
                {d.badge && (
                  <NavBadge kind={d.badge} compact className="absolute -top-1 right-0.5" />
                )}
                <span className={active ? "whitespace-nowrap" : "sr-only"}>{d.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {ask.offered && (
        <button
          type="button"
          onClick={() => useAskDock.setState({ open: true })}
          aria-label={ask.unread ? `${ASK_LABEL}, has news` : ASK_LABEL}
          title={ASK_LABEL}
          data-testid="tab-bar-ask"
          className="tap pointer-events-auto relative inline-flex size-[54px] shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface-2/90 text-muted shadow-pop backdrop-blur-md transition-colors hover:text-text"
        >
          <Compass aria-hidden className="size-5" />
          {ask.unread && <span className="absolute top-3 right-3 size-2 rounded-full bg-accent" />}
        </button>
      )}
    </nav>
  );
}

/**
 * Swipe along the tab bar to move between tabs: the pill starts on the current tab and steps one
 * tab per tab width travelled (at least one), wherever the finger is, and lifting it opens that
 * tab. Like paging, the direction is natural: swiping left moves to the next tab on the right.
 * The tab under the pill takes the pill's text colour while it moves. A tap is a plain link.
 */
function useTabBarScrub(
  list: RefObject<HTMLUListElement | null>,
  thumb: RefObject<HTMLSpanElement | null>,
  targets: RefObject<string[]>,
  hidden: boolean,
): void {
  const navigate = useNavigate();
  useEffect(() => {
    const root = list.current;
    if (hidden || !root) return;
    let track: {
      x: number;
      y: number;
      scrubbing: boolean;
      origin: number;
      index: number;
    } | null = null;
    const tabs = () =>
      Array.from(root.children).filter((c): c is HTMLLIElement => c.tagName === "LI");
    const activeIndex = () => {
      const li = root.querySelector<HTMLElement>('[aria-current="page"]')?.closest("li");
      return li ? tabs().indexOf(li as HTMLLIElement) : -1;
    };
    const indexAt = (x: number) => {
      const lis = tabs();
      let best = -1;
      let dist = Number.POSITIVE_INFINITY;
      lis.forEach((li, i) => {
        const r = li.getBoundingClientRect();
        const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        if (d < dist) {
          dist = d;
          best = i;
        }
      });
      return best;
    };
    const moveThumb = (i: number) => {
      const el = thumb.current;
      const li = tabs()[i];
      if (!el || !li) return;
      el.style.transition =
        "transform 180ms cubic-bezier(0.2, 0.9, 0.25, 1), width 180ms cubic-bezier(0.2, 0.9, 0.25, 1), opacity 160ms";
      el.style.opacity = "1";
      el.style.transform = `translateX(${li.offsetLeft}px)`;
      el.style.width = `${li.offsetWidth}px`;
      tabs().forEach((t, j) => {
        const a = t.querySelector<HTMLElement>("a");
        if (a) a.dataset.lit = j === i ? "1" : "0";
      });
    };
    const unlight = () => {
      for (const a of root.querySelectorAll<HTMLElement>("[data-lit]")) delete a.dataset.lit;
    };
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (e.touches.length !== 1 || !t) {
        track = null;
        return;
      }
      const active = activeIndex();
      const origin = active >= 0 ? active : indexAt(t.clientX);
      track = { x: t.clientX, y: t.clientY, scrubbing: false, origin, index: origin };
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!track || !t) return;
      if (!track.scrubbing) {
        const axis = lockAxis(t.clientX - track.x, t.clientY - track.y);
        if (axis === null) return;
        if (axis === "y") {
          track = null;
          return;
        }
        track.scrubbing = true;
      }
      e.preventDefault();
      const lis = tabs();
      const dx = t.clientX - track.x;
      const step = lis.length > 0 ? root.clientWidth / lis.length : 1;
      const travel = Math.max(0, Math.abs(dx) - SLOP);
      const steps = -Math.sign(dx) * Math.ceil(travel / step);
      const i = Math.max(0, Math.min(lis.length - 1, track.origin + steps));
      if (i !== track.index) {
        track.index = i;
        moveThumb(i);
      }
    };
    const onEnd = (e: TouchEvent) => {
      const done = track;
      track = null;
      if (!done?.scrubbing) return;
      // No click after a scrub: the finger may have lifted on a tab it did not start on.
      e.preventDefault();
      const to = targets.current?.[done.index];
      if (to && to !== window.location.pathname) navigate(to);
      else if (to) {
        // Back on the current tab: put the pill where it belongs (its label is showing).
        const cur = root.querySelector<HTMLElement>('[aria-current="page"]');
        const li = cur?.closest("li");
        if (li) moveThumb(tabs().indexOf(li as HTMLLIElement));
        unlight();
      }
    };
    const onCancel = () => {
      const done = track;
      track = null;
      if (!done?.scrubbing) return;
      const li = root.querySelector<HTMLElement>('[aria-current="page"]')?.closest("li");
      if (li) moveThumb(tabs().indexOf(li as HTMLLIElement));
      unlight();
    };
    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd, { passive: false });
    root.addEventListener("touchcancel", onCancel);
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onCancel);
    };
  }, [list, thumb, targets, hidden, navigate]);
}
