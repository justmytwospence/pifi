import type { Location } from "react-router";
import type { NavLayout } from "../navigation";
import { type ScreenRef, screenChain } from "./screens";

/** One mounted screen and the location it renders. */
export interface Frame {
  key: string;
  location: Location;
}

export interface TabStack {
  tab: string;
  frames: Frame[];
}

export type TransitionKind = "none" | "push" | "pop" | "replace" | "tab";

export interface StackState {
  location: Location;
  navKey: string;
  /** The tab on screen. */
  active: string;
  /** Every tab's stack, most recently active first. */
  tabs: TabStack[];
  /** The frame being popped, kept for its exit animation. */
  exiting: Frame | null;
  transition: { id: number; kind: TransitionKind };
}

/** How many tabs keep their stacks. */
const KEEP_TABS = 6;

export function navKeyOf(nav: Pick<NavLayout, "bar">): string {
  return nav.bar.map((d) => d.id).join(",");
}

function syntheticLocation(ref: ScreenRef): Location {
  return { pathname: ref.path, search: "", hash: "", state: null, key: `stack:${ref.key}` };
}

/** The stacks after a navigation to `location`. */
export function nextStack(
  prev: StackState | null,
  location: Location,
  nav: Pick<NavLayout, "bar">,
): StackState {
  const chain = screenChain(location.pathname, nav);
  const tab = chain[0]!.key;
  const old = prev?.tabs.find((t) => t.tab === tab);
  const frames: Frame[] = chain.map((ref, i) => {
    if (i === chain.length - 1) return { key: ref.key, location };
    const kept = old?.frames.find((f) => f.key === ref.key);
    return kept && kept.location.pathname === ref.path
      ? kept
      : { key: ref.key, location: syntheticLocation(ref) };
  });
  let kind: TransitionKind = "none";
  let exiting: Frame | null = null;
  if (prev) {
    if (prev.active !== tab) kind = "tab";
    else {
      const before = old?.frames.map((f) => f.key) ?? [];
      const after = frames.map((f) => f.key);
      const prefix = (a: string[], b: string[]) => a.every((k, i) => b[i] === k);
      if (after.length === before.length + 1 && prefix(before, after)) kind = "push";
      else if (before.length === after.length + 1 && prefix(after, before)) {
        kind = "pop";
        exiting = old!.frames[old!.frames.length - 1]!;
      } else if (before.length === after.length && prefix(before, after)) kind = "none";
      else kind = "replace";
    }
  }
  const others = (prev?.tabs ?? []).filter((t) => t.tab !== tab);
  return {
    location,
    navKey: navKeyOf(nav),
    active: tab,
    tabs: [{ tab, frames }, ...others].slice(0, KEEP_TABS),
    exiting,
    transition: { id: (prev?.transition.id ?? 0) + (kind === "none" ? 0 : 1), kind },
  };
}

/** Where a tab button goes: back to where that tab was left, or its root. */
export function tabHref(state: StackState, tab: string, rootPath: string): string {
  if (state.active === tab) return rootPath;
  const stack = state.tabs.find((t) => t.tab === tab);
  if (!stack || stack.frames.length < 2) return rootPath;
  const top = stack.frames[stack.frames.length - 1]!.location;
  return top.pathname + top.search;
}
