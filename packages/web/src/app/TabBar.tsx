import { Compass, Ellipsis } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Menu } from "../components/ui/Menu";
import { useAskDock } from "../features/desk/AskCorner";
import { cn } from "../lib/cn";
import { lockAxis, SLOP } from "../lib/gestures";
import { haptic } from "../lib/haptics";
import { useNoticeCounts } from "../sync/notices";
import { useAttentionCount } from "../sync/store";
import { ASK_LABEL } from "./ask";
import { useChrome, useTopPrimary } from "./chrome";
import { NavBadge } from "./NavBadge";
import { isActive, useNavLayout } from "./navigation";
import { activeFrame, stackDepth, useTabHref } from "./stack/StackHost";
import { useComposingWithKeyboard } from "./useComposing";

const MORE = { to: "/more", label: "More", icon: Ellipsis };

/** Re-tapping the current tab scrolls its screen to the top. */
export function scrollToTop(): void {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const behavior = reduced ? "auto" : "smooth";
  const root = activeFrame() ?? document.getElementById("main");
  if (!root) return;
  root.scrollTo({ top: 0, behavior });
  for (const el of root.querySelectorAll<HTMLElement>("[data-screen-scroll], [data-scroll-root]")) {
    el.scrollTo({ top: 0, behavior });
  }
}

/**
 * The phone's tab bar: a floating glass bar with every tab's icon and label, and beside it the
 * screen's primary action (or Ask PiFi). Each tab keeps its place: tapping it returns to the
 * screen it was left on, tapping the current one goes to its root and then to the top.
 */
export function TabBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const attentionCount = useAttentionCount();
  const counts = useNoticeCounts();
  const composing = useComposingWithKeyboard();
  const hiddenByView = useChrome((s) => s.hideBottomNav > 0);
  const nav = useNavLayout();
  const ask = useAskDock();
  const primary = useTopPrimary();
  const href = useTabHref();
  const hidden = composing || hiddenByView;
  // Screens pad their end by this much so the floating bar never covers their last row.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--shell-bottom",
      hidden ? "0px" : "calc(max(var(--safe-bottom) - 12px, 10px) + 4.75rem)",
    );
    return () => {
      document.documentElement.style.removeProperty("--shell-bottom");
    };
  }, [hidden]);
  // The highlight behind the current tab slides to the next one instead of jumping.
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
    ...nav.bar.map((d) => ({ ...d, key: d.id as string })),
    {
      ...MORE,
      key: "more",
      id: "more",
      // A page moved under More still shows its count here.
      badge: nav.more.find((m) => m.badge)?.badge,
      match: ["/more", ...nav.more.flatMap((m) => m.match)],
    },
  ];
  const targets = useRef<string[]>([]);
  targets.current = items.map((d) => href(d.key, d.to));
  useTabBarScrub(list, thumb, targets, hidden);
  const askInBar = nav.bar.some((d) => d.id === "ask");
  if (hidden) return null;
  return (
    <nav aria-label="Primary" className="pifi-tabbar-wrap pointer-events-none">
      <ul
        ref={list}
        data-testid="tab-bar"
        className="pifi-tabbar pifi-glass pointer-events-auto touch-none"
      >
        <span
          ref={thumb}
          aria-hidden
          className="pifi-motion pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-[rgb(128_128_128/0.18)] opacity-0"
        />
        {items.map((d, i) => {
          const active = isActive(d, pathname);
          const Icon = d.icon;
          return (
            <li key={d.key} className="relative flex min-w-0 flex-1">
              <Link
                to={targets.current[i]!}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (!active) {
                    haptic("select");
                    return;
                  }
                  e.preventDefault();
                  if (stackDepth() > 1) navigate(d.to);
                  else scrollToTop();
                }}
                className="pifi-tab tap"
              >
                <Icon aria-hidden className="size-6 shrink-0" />
                {d.badge && <NavBadge kind={d.badge} compact className="pifi-tab-badge" />}
                <span className="max-w-full truncate">{d.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {primary ? (
        primary.menu ? (
          <Menu
            label={primary.label}
            items={primary.menu}
            side="top"
            trigger={(p) => (
              <button
                {...p}
                type="button"
                aria-label={primary.label}
                title={primary.title ?? primary.label}
                data-testid={primary.testId}
                disabled={primary.disabled}
                className="pifi-fab tap pointer-events-auto"
              >
                {primary.icon}
              </button>
            )}
          />
        ) : (
          <button
            type="button"
            aria-label={primary.label}
            title={primary.title ?? primary.label}
            data-testid={primary.testId}
            disabled={primary.disabled}
            onClick={primary.onPress}
            className="pifi-fab tap pointer-events-auto [&>svg]:size-7"
          >
            {primary.icon}
          </button>
        )
      ) : (
        ask.offered &&
        !askInBar && (
          <button
            type="button"
            onClick={() => useAskDock.setState({ open: true })}
            aria-label={ask.unread ? `${ASK_LABEL}, has news` : ASK_LABEL}
            title={ASK_LABEL}
            data-testid="tab-bar-ask"
            className={cn(
              "pifi-fab pifi-glass tap pointer-events-auto relative text-text [background:var(--pifi-glass)]",
            )}
          >
            <Compass aria-hidden className="size-6" />
            {ask.unread && (
              <span className="absolute top-3.5 right-3.5 size-2 rounded-full bg-accent" />
            )}
          </button>
        )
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
