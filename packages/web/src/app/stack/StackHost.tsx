import {
  Activity,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Location, useLocation, useNavigate } from "react-router";
import { create } from "zustand";
import { motion } from "../../lib/motion";
import { shell } from "../../native/native";
import { isIos } from "../../push";
import { useNavLayout } from "../navigation";
import { ShellRoutes } from "../routes";
import { hasBackState } from "../useBackTo";
import { type Frame, navKeyOf, nextStack, type StackState, tabHref } from "./model";
import { useStackSwipeBack } from "./swipeBack";

export interface FrameInfo {
  key: string;
  /** 1 for a tab's root. */
  depth: number;
  /** The frame on screen (the others are hidden or underneath). */
  top: boolean;
  /** Where Back goes from this frame. */
  parentPath: string | null;
}

const FrameContext = createContext<FrameInfo>({ key: "", depth: 0, top: true, parentPath: null });

/** The stack frame a view is rendered in (outside the phone's stack: the only one, on top). */
export function useFrame(): FrameInfo {
  return useContext(FrameContext);
}

/** The live stacks, for the tab bar (which sits beside the stack, not in it). */
const useStacks = create<{ state: StackState | null }>(() => ({ state: null }));

/** Where a tab button leads: back to where its stack was left, or its root. */
export function useTabHref(): (id: string, rootPath: string) => string {
  const state = useStacks((s) => s.state);
  return (id, rootPath) => (state ? tabHref(state, id, rootPath) : rootPath);
}

/** The frame on screen in the phone's stack, or null outside it. */
export function activeFrame(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#main [data-frame]:not([inert])");
}

const live: { depth: number; back: (() => void) | null } = { depth: 0, back: null };

/** How many screens the current tab has stacked (0 outside the phone's stack). */
export function stackDepth(): number {
  return live.depth;
}

/** Go back one screen in the current tab; false when already at its root. */
export function stackBack(): boolean {
  if (live.depth < 2 || !live.back) return false;
  live.back();
  return true;
}

/** Scroll positions of a frame's scrollers, kept while it is hidden (hiding resets them). */
const scrolls = new WeakMap<Element, number>();

function FrameView({
  tab,
  frame,
  info,
  visible,
}: {
  tab: string;
  frame: Frame;
  info: FrameInfo;
  visible: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof Element) scrolls.set(t, t.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => el.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !el) return;
    for (const s of [el, ...el.querySelectorAll("[data-screen-scroll], [data-scroll-root]")]) {
      const top = scrolls.get(s);
      if (top !== undefined && s.scrollTop !== top) s.scrollTop = top;
    }
  }, [visible]);
  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <div
        ref={ref}
        data-frame
        data-frame-tab={tab}
        data-frame-key={frame.key}
        data-scroll-root
        inert={!info.top}
        className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg"
        style={{ paddingBottom: "var(--shell-bottom, 0px)" }}
      >
        <FrameContext.Provider value={info}>
          <ShellRoutes location={frame.location} />
        </FrameContext.Provider>
      </div>
    </Activity>
  );
}

const pathOf = (l: Location) => l.pathname + l.search;

/**
 * The phone's screens: a stack per tab, derived from the URL. Every frame a tab has opened stays
 * mounted (hidden when covered), so going back returns to it as it was; a push slides in over
 * it, a pop slides away to reveal it, and in the installed iOS app a swipe from the left edge
 * drags the top screen off the one beneath.
 */
export function StackHost() {
  const location = useLocation();
  const navigate = useNavigate();
  const nav = useNavLayout();
  const navKey = navKeyOf(nav);
  const [state, setState] = useState<StackState>(() => nextStack(null, location, nav));
  let current = state;
  if (state.location !== location || state.navKey !== navKey) {
    current = nextStack(state, location, nav);
    setState(current);
  }
  const [settled, setSettled] = useState(current.transition.id);
  const [swiping, setSwiping] = useState(false);
  const skipAnimation = useRef(false);
  const host = useRef<HTMLElement>(null);

  const active = current.tabs[0]!;
  const top = active.frames[active.frames.length - 1]!;
  const under = active.frames[active.frames.length - 2] ?? null;
  const animating = current.transition.id !== settled;
  const kind = current.transition.kind;

  // Back from the top frame: history when it was opened from its parent, else to the parent.
  const backRef = useRef<() => void>(() => undefined);
  backRef.current = () => {
    if (!under) return;
    if (hasBackState(top.location.state)) navigate(-1);
    else navigate(pathOf(under.location), { replace: true });
  };
  useEffect(() => {
    live.depth = active.frames.length;
    live.back = () => backRef.current();
    return () => {
      live.depth = 0;
      live.back = null;
    };
  });

  const frameEl = (key: string) =>
    host.current?.querySelector<HTMLElement>(
      `[data-frame-tab="${CSS.escape(active.tab)}"][data-frame-key="${CSS.escape(key)}"]`,
    ) ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per transition
  useLayoutEffect(() => {
    if (!animating) return;
    const id = current.transition.id;
    const done = () => setSettled(id);
    const m = motion();
    if (skipAnimation.current || m.reduced || (kind !== "push" && kind !== "pop")) {
      skipAnimation.current = false;
      done();
      return;
    }
    const topEl = frameEl(top.key);
    const otherKey = kind === "push" ? under?.key : current.exiting?.key;
    const otherEl = otherKey ? frameEl(otherKey) : null;
    if (!topEl || typeof topEl.animate !== "function") return done();
    const opts = { duration: m.push, easing: m.ease };
    const covered = [
      { transform: "none", opacity: 1 },
      { transform: "translateX(-28%)", opacity: 0.6 },
    ];
    const away = [{ transform: "none" }, { transform: "translateX(100%)" }];
    const animations =
      kind === "push"
        ? [topEl.animate([...away].reverse(), opts), otherEl?.animate(covered, opts)]
        : [topEl.animate([...covered].reverse(), opts), otherEl?.animate(away, opts)];
    if (otherEl) otherEl.style.zIndex = kind === "pop" ? "2" : "";
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      for (const a of animations) a?.cancel();
      if (otherEl) otherEl.style.zIndex = "";
      done();
    };
    Promise.all(animations.filter(Boolean).map((a) => a!.finished)).then(finish, finish);
    return () => {
      if (!finished) finish();
    };
  }, [current.transition.id]);

  const swipeEnabled = isIos() && shell() === "pwa";
  useStackSwipeBack(swipeEnabled, {
    canPop: () => !!under && !animating,
    under: () => (under ? frameEl(under.key) : null),
    top: () => frameEl(top.key),
    show: () => setSwiping(true),
    settle: (committed) => {
      if (committed) {
        skipAnimation.current = true;
        backRef.current();
      }
      setSwiping(false);
    },
  });

  // Commit the tab targets before the page is interactive: a quick second tap must not see
  // the previous tab's root URL while its saved stack is still waiting on a passive effect.
  useLayoutEffect(() => {
    useStacks.setState({ state: current });
  }, [current]);
  useLayoutEffect(() => () => useStacks.setState({ state: null }), []);
  const views: React.ReactNode[] = [];
  for (const tab of current.tabs) {
    const isActive = tab === active;
    tab.frames.forEach((frame, i) => {
      const isTop = isActive && i === tab.frames.length - 1;
      const isUnder = isActive && i === tab.frames.length - 2;
      const visible = isTop || (isUnder && (swiping || (animating && kind === "push")));
      views.push(
        <FrameView
          key={`${tab.tab}:${frame.key}`}
          tab={tab.tab}
          frame={frame}
          visible={visible}
          info={{
            key: frame.key,
            depth: i + 1,
            top: isTop,
            parentPath: i > 0 ? pathOf(tab.frames[i - 1]!.location) : null,
          }}
        />,
      );
    });
  }
  if (current.exiting && animating && kind === "pop") {
    views.push(
      <FrameView
        key={`${active.tab}:${current.exiting.key}`}
        tab={active.tab}
        frame={current.exiting}
        visible
        info={{ key: current.exiting.key, depth: 0, top: false, parentPath: null }}
      />,
    );
  }

  return (
    <main
      ref={host}
      id="main"
      tabIndex={-1}
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden outline-none"
    >
      {views}
    </main>
  );
}
