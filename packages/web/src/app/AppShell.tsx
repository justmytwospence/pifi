import { Keyboard, Moon, Sun, TriangleAlert } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Menu } from "../components/ui/Menu";
import { Spinner } from "../components/ui/Spinner";
import { statusInfo } from "../components/ui/StatusChip";
import { ApiMismatchBanner, ReconnectingBanner } from "../components/ui/states";
import { Toaster } from "../components/ui/Toast";
import { OpenInClientDialog } from "../features/clients/OpenInClient";
import { useConfigStatus } from "../features/config/useConfigStatus";
import { HintsOverlay } from "../features/keymap/HintsOverlay";
import { KeyboardHelp } from "../features/keymap/KeyboardHelp";
import { LeaderMenu } from "../features/keymap/LeaderMenu";
import { useKeymapRuntime } from "../features/keymap/useKeymapRuntime";
import { CommandPalette } from "../features/palette/CommandPalette";
import { usePalette } from "../features/palette/registry";
import { SharedSessions } from "../features/palette/SharedSessions";
import { cn } from "../lib/cn";
import { EmbedShell } from "../native/EmbedShell";
import { shell } from "../native/native";
import { usePrefs } from "../prefs";
import { syncClient } from "../sync/client";
import { useApiMismatch, useConnectionState, useStaleSince } from "../sync/store";
import { NavBadge } from "./NavBadge";
import { isActive, type NavId, useNavLayout } from "./navigation";
import { ShellRoutes } from "./routes";
import { StackHost } from "./stack/StackHost";
import { TabBar } from "./TabBar";
import { useActiveScheme, useSchemeTheme, useSystemDark } from "./theme";
import { THEMES, toggledMode } from "./themeRegistry";
import { useAppBadge } from "./useAppBadge";
import { useBreakpoint } from "./useBreakpoint";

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
 * App frame. Wide: a narrow fixed rail with every destination, and the page on an inset canvas.
 * Phone: the stack navigator under the floating tab bar
 * (docs/platforms.md). In the native app: only the page; the app draws the bars.
 */
export function AppShell() {
  const bp = useBreakpoint();
  useKeymapRuntime();
  useAppBadge();
  if (shell() === "native") return <EmbedShell />;
  return bp === "mobile" ? <PhoneShell /> : <WideShell />;
}

/** The overlays every shell has. */
function Overlays() {
  // A toast names what it is about, so none shows over a masked list.
  const sharing = usePalette((s) => s.sharing);
  return (
    <>
      <CommandPalette />
      <SharedSessions />
      <KeyboardHelp />
      <LeaderMenu />
      <HintsOverlay />
      {!sharing && <Toaster />}
    </>
  );
}

function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only z-[70] rounded bg-surface px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
    >
      Skip to content
    </a>
  );
}

function PhoneShell() {
  const connState = useConnectionState();
  const apiMismatch = useApiMismatch();
  const staleSince = useStaleSince();
  return (
    <div className="pifi-phone-shell fixed inset-x-0 top-0 flex h-[var(--pifi-vh,100dvh)] min-w-0 flex-col overflow-hidden">
      <SkipLink />
      <div data-shell-banners className="safe-pt empty:hidden">
        <ApiMismatchBanner mismatch={apiMismatch} />
        <ConfigErrorBanner />
      </div>
      <ReconnectingBanner
        state={connState}
        lastSyncedAt={staleSince}
        onRetry={() => syncClient.reconnectNow()}
      />
      <StackHost />
      <OpenInClientDialog />
      <TabBar />
      <Overlays />
    </div>
  );
}

function WideShell() {
  const connState = useConnectionState();
  const apiMismatch = useApiMismatch();
  const staleSince = useStaleSince();
  const { pathname } = useLocation();
  // Pages sit on the canvas; the session view draws its own regions (CodeLayout).
  const canvas = !pathname.startsWith("/code");
  return (
    <div
      className={cn(
        "flex h-dvh min-h-0 w-full min-w-0 flex-row overflow-hidden",
        // A phone on its side reports a safe area on both sides (the sensor housing is on either
        // one): the rail keeps clear of the left one, the content of the right one. The content
        // has no margin of its own, so it takes the whole inset.
        "pr-[var(--safe-right)]",
      )}
    >
      <SkipLink />
      <Rail />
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
            // One canvas beside the rail, set off by a hairline: no inset sheet.
            canvas && "pifi-canvas border-l border-[var(--workspace-rule)]",
          )}
        >
          <ScrollReset />
          <ShellRoutes />
        </main>
        <OpenInClientDialog />
      </div>
      <Overlays />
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
function ThemeToggle() {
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
          className={RAIL_BUTTON}
          data-testid="theme-toggle"
        >
          <Icon aria-hidden className="size-5 shrink-0" />
          <span className="sr-only">{label}</span>
        </button>
      )}
    />
  );
}

const RAIL_BUTTON =
  "tap flex h-11 w-full items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-text";

/** Labels too long for the rail; the link keeps the full name. */
const RAIL_SHORT: Partial<Record<NavId, string>> = { automations: "Auto" };

function Rail() {
  const { pathname } = useLocation();
  const nav = useNavLayout();
  const connState = useConnectionState();
  const conn = statusInfo({ kind: "connection", value: connState });
  const ConnIcon = conn.icon;

  return (
    <div
      className="relative z-30 shrink-0"
      // The items' own 0.25rem margin counts toward the inset.
      style={{ width: "calc(var(--rail-width) + max(0px, var(--safe-left) - 0.25rem))" }}
    >
      {/* Too short for every item (a phone on its side), it scrolls instead of cutting the end off. */}
      <nav
        aria-label="Primary"
        data-keyboard-scope
        tabIndex={-1}
        data-testid="rail"
        className="flex h-full w-full flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-bg pl-[max(0px,calc(var(--safe-left)-0.25rem))] [scrollbar-width:none] safe-pt safe-pb [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex h-14 shrink-0 items-center justify-center short:hidden" aria-hidden>
          <img src="/icon.svg" alt="" className="size-9 shrink-0 rounded-lg" />
        </div>
        <ul className="flex flex-1 flex-col gap-1 px-1 py-2 short:gap-0.5 short:py-1">
          {nav.all.map((d) => {
            const active = isActive(d, pathname);
            const Icon = d.icon;
            return (
              <li key={d.id}>
                <Link
                  to={d.to}
                  data-keyboard-item
                  aria-current={active ? "page" : undefined}
                  aria-label={RAIL_SHORT[d.id] && d.label}
                  title={`${d.label}: ${d.description}`}
                  className={cn(
                    "tap relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-lg text-caption font-medium",
                    active
                      ? "bg-surface-2 text-text"
                      : "text-muted hover:bg-surface-2 hover:text-text",
                  )}
                >
                  <Icon aria-hidden className="size-5 shrink-0" />
                  <span className="max-w-full truncate">{RAIL_SHORT[d.id] ?? d.label}</span>
                  {d.badge && (
                    <NavBadge
                      // The Sessions badge already counts the sessions Activity lists.
                      kind={d.badge === "attention" ? "activity" : d.badge}
                      compact
                      className="absolute -top-0.5 right-0"
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-1 px-2 py-2 short:gap-0.5 short:py-1">
          <ThemeToggle />
          <button
            type="button"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={() => usePalette.getState().setHelpOpen(true)}
            className={cn(RAIL_BUTTON, "pointer-coarse:short:hidden")}
          >
            <Keyboard aria-hidden className="size-5 shrink-0" />
          </button>
          <Link
            to="/settings/hosts"
            aria-label={`Connection: ${conn.label}. Open hosts`}
            title={`Connection: ${conn.label}`}
            className={RAIL_BUTTON}
          >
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
          </Link>
        </div>
      </nav>
    </div>
  );
}
