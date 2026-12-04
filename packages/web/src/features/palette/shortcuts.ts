/** What the DOM navigation in navigation.ts can do. */
export type NavigationAction =
  | "next"
  | "previous"
  | "first"
  | "last"
  | "left"
  | "right"
  | "search"
  | "composer";

interface NavigationKeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
}

export function verticalNavigationDelta(key: string, enabled: boolean): number {
  if (key === "ArrowDown" || (enabled && key === "j")) return 1;
  if (key === "ArrowUp" || (enabled && key === "k")) return -1;
  return 0;
}

export function horizontalNavigationDelta(key: string, enabled: boolean): number {
  if (key === "ArrowRight" || (enabled && key === "l")) return 1;
  if (key === "ArrowLeft" || (enabled && key === "h")) return -1;
  return 0;
}

export function paletteNavigationDelta(e: NavigationKeyLike): number {
  const ctrl = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  if (e.key === "ArrowDown" || (ctrl && (e.key === "j" || e.key === "n"))) return 1;
  if (e.key === "ArrowUp" || (ctrl && (e.key === "k" || e.key === "p"))) return -1;
  return 0;
}
