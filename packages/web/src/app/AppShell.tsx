import { Ellipsis, Keyboard, Moon, PanelLeftClose, PanelLeftOpen, Sun } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { CountBadge } from "../components/ui/Badge";
import { Menu } from "../components/ui/Menu";
import { Spinner } from "../components/ui/Spinner";
import { statusInfo } from "../components/ui/StatusChip";
import { ApiMismatchBanner, ReconnectingBanner } from "../components/ui/states";
import { Toaster } from "../components/ui/Toast";
import { HintsOverlay } from "../features/keymap/HintsOverlay";
import { KeyboardHelp } from "../features/keymap/KeyboardHelp";
import { LeaderMenu } from "../features/keymap/LeaderMenu";
import { useKeymapRuntime } from "../features/keymap/useKeymapRuntime";
import { CommandPalette } from "../features/palette/CommandPalette";
import { usePalette } from "../features/palette/registry";
import { cn } from "../lib/cn";
import { usePrefs } from "../prefs";
import { isIos, isStandalone } from "../push";
import { syncClient } from "../sync/client";
import {
  useApiMismatch,
  useAttentionCount,
  useConnectionState,
  useStaleSince,
} from "../sync/store";
import { useChrome } from "./chrome";
import { isActive, useNavLayout } from "./navigation";
import { useActiveScheme, useSchemeTheme, useSystemDark } from "./theme";
import { THEMES, toggledMode } from "./themeRegistry";
import { useAppBadge } from "./useAppBadge";
import { useBreakpoint } from "./useBreakpoint";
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
  useKeymapRuntime();
  useAppBadge();
  useEdgeSwipeBack(mobile && isIos() && isStandalone());
  return (
    <div
      className={cn(
        "flex h-dvh min-h-0 w-full min-w-0 overflow-hidden",
        mobile ? "flex-col" : "flex-row",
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
        <ReconnectingBanner
          state={connState}
          lastSyncedAt={staleSince}
          onRetry={() => syncClient.reconnectNow()}
        />
        <main
          id="main"
          tabIndex={-1}
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
          style={{ paddingBottom: mobile ? "var(--shell-bottom, 0px)" : undefined }}
        >
          <ScrollReset />
          <Outlet />
        </main>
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
  const expanded = usePrefs((s) => s.railExpanded);
  const setPref = usePrefs((s) => s.set);
  const { pathname } = useLocation();
  const count = useAttentionCount();
  const nav = useNavLayout();
  const connState = useConnectionState();
  const conn = statusInfo({ kind: "connection", value: connState });
  const ConnIcon = conn.icon;

  return (
    <div
      className="pifi-motion relative z-30 shrink-0 transition-[width] duration-200 ease-out"
      style={{ width: expanded ? "var(--rail-expanded-width)" : "var(--rail-width)" }}
    >
      <nav
        aria-label="Primary"
        data-keyboard-scope
        tabIndex={-1}
        className="flex h-full w-full flex-col overflow-hidden border-r border-border bg-bg safe-pt safe-pb"
      >
        <div className="flex h-14 items-center gap-2 px-3.5" aria-hidden={!expanded}>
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
        <ul className="flex flex-1 flex-col gap-1 px-2 py-2">
          {nav.all.map((d) => {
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
                      ? "bg-surface-2 text-text"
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
                  {d.badge === "attention" && (
                    <CountBadge
                      count={count}
                      label="need attention"
                      className={expanded ? "" : "absolute -top-0.5 right-0"}
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-1 border-t border-border px-2 py-2">
          <ThemeToggle expanded={expanded} />
          <button
            type="button"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={() => usePalette.getState().setHelpOpen(true)}
            className="tap flex h-11 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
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
            className="tap flex h-11 items-center gap-3 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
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
  const count = useAttentionCount();
  const composing = useComposingWithKeyboard();
  const hiddenByView = useChrome((s) => s.hideBottomNav > 0);
  const nav = useNavLayout();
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
  }, [pathname, hidden, nav.bar.length, count]);
  if (hidden) return null;
  return (
    <nav
      aria-label="Primary"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-center bg-linear-to-t from-bg/95 to-bg/0 pt-4 safe-pb-2"
    >
      <ul
        ref={list}
        className="pointer-events-auto relative flex items-center gap-0.5 rounded-full border border-border-strong bg-surface-2/90 p-1 shadow-pop backdrop-blur-md"
      >
        <span
          ref={thumb}
          aria-hidden
          className="pifi-motion pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-text opacity-0"
        />
        {[
          ...nav.bar,
          {
            ...MORE,
            id: "more",
            // Attention moved under More still shows its count here.
            badge: nav.more.some((m) => m.badge === "attention")
              ? ("attention" as const)
              : undefined,
            match: ["/more", ...nav.more.flatMap((m) => m.match)],
          },
        ].map((d) => {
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
                  "relative flex h-11 min-w-12 items-center justify-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors",
                  active ? "text-bg" : "text-muted",
                )}
              >
                <Icon aria-hidden className="size-5 shrink-0" />
                {d.badge === "attention" && (
                  <CountBadge
                    count={count}
                    label="need attention"
                    className="absolute -top-1 right-0.5"
                  />
                )}
                <span className={active ? "whitespace-nowrap" : "sr-only"}>{d.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
