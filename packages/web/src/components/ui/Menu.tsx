import { Check } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useBreakpoint } from "../../app/useBreakpoint";
import { verticalNavigationDelta } from "../../features/palette/shortcuts";
import { cn } from "../../lib/cn";
import { usePrefs } from "../../prefs";
import { ActionSheet } from "./ActionSheet";
import { registerKeyboardLayer, topKeyboardLayer } from "./keyboardLayers";

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Short explanation shown under the label (e.g. why it is disabled). */
  hint?: string;
  /** What the item does, in one sentence: a hover tooltip and the item's accessible description. */
  description?: string;
  /** A radio or checkbox item shows a check mark when `checked`. */
  kind?: "radio" | "checkbox";
  checked?: boolean;
}

/** A non-interactive label above a group of items. */
export interface MenuHeading {
  id: string;
  heading: string;
}

export interface MenuProps {
  /** Render the trigger; spread the given props onto a button. */
  trigger: (props: {
    ref: React.Ref<HTMLButtonElement>;
    onClick: () => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
    "aria-haspopup": "menu";
    "aria-expanded": boolean;
    "aria-controls": string;
  }) => ReactNode;
  items: (MenuItem | MenuHeading | "separator")[];
  align?: "start" | "end";
  /** Open below (default) or above the trigger. */
  side?: "bottom" | "top";
  /** Extra classes for the wrapper (e.g. `w-full`). */
  className?: string;
  /** Accessible name of the menu. */
  label: string;
  /** Controlled open state (a long-press can open the menu). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** "auto" opens as a bottom sheet on the phone; "dropdown" always drops down. */
  presentation?: "auto" | "dropdown";
  /** Phone sheet heading (defaults to the label) and a line under it. */
  sheetTitle?: ReactNode;
  sheetDescription?: ReactNode;
  /**
   * Draw the menu over everything at the trigger, so no clipping or scrolling parent cuts it off:
   * kept inside the window, on the side with room, scrolling when it is taller than that.
   */
  floating?: boolean;
}

const EDGE = 8;
const GAP = 4;
const MAX_HEIGHT = 448;
const UNPLACED: CSSProperties = { position: "fixed", top: 0, left: 0, visibility: "hidden" };

/** Where a floating menu goes for its trigger, inside what is visible of the window. */
export function placeMenu(
  trigger: { left: number; right: number; top: number; bottom: number },
  menu: { width: number; height: number },
  view: { left: number; top: number; width: number; height: number },
  { align, side }: { align: "start" | "end"; side: "bottom" | "top" },
): { left: number; min: number; max: number; top: number; maxHeight: number } {
  const below = view.top + view.height - EDGE - (trigger.bottom + GAP);
  const above = trigger.top - GAP - (view.top + EDGE);
  const wanted = Math.min(menu.height, MAX_HEIGHT);
  const [own, other] = side === "bottom" ? [below, above] : [above, below];
  const flip = wanted > own && other > own;
  const under = (side === "bottom") !== flip;
  const maxHeight = Math.max(0, Math.min(MAX_HEIGHT, under ? below : above));
  const min = view.left + EDGE;
  return {
    left: align === "end" ? trigger.right - menu.width : trigger.left,
    min,
    max: Math.max(min, view.left + view.width - EDGE - menu.width),
    top: under ? trigger.bottom + GAP : trigger.top - GAP - Math.min(wanted, maxHeight),
    maxHeight,
  };
}

/** Popup menu with arrow-key navigation, Escape and outside click to close. */
export function Menu({
  trigger,
  items,
  align = "end",
  side = "bottom",
  label,
  className,
  open: controlledOpen,
  onOpenChange,
  presentation = "auto",
  sheetTitle,
  sheetDescription,
  floating,
}: MenuProps) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    setInnerOpen(value);
    onOpenChangeRef.current?.(value);
  };
  const phone = useBreakpoint() === "mobile";
  const sheet = presentation === "auto" && phone;
  const id = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [fixed, setFixed] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open || sheet || !floating) {
      setFixed(null);
      return;
    }
    const place = () => {
      const trigger = btnRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const vv = window.visualViewport;
      const at = placeMenu(
        trigger.getBoundingClientRect(),
        { width: menu.offsetWidth, height: menu.scrollHeight + 2 },
        {
          left: vv?.offsetLeft ?? 0,
          top: vv?.offsetTop ?? 0,
          width: vv?.width ?? window.innerWidth,
          height: vv?.height ?? window.innerHeight,
        },
        { align, side },
      );
      setFixed({
        position: "fixed",
        left: `clamp(calc(${at.min}px + var(--safe-left, 0px)), ${at.left}px, calc(${at.max}px - var(--safe-right, 0px)))`,
        top: at.top,
        maxHeight: at.maxHeight,
      });
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && menuRef.current?.contains(e.target))) place();
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (menuRef.current) ro?.observe(menuRef.current);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, sheet, floating, side, align]);

  const focusItem = (dir: 1 | -1 | "first" | "last") => focusMenuItem(menuRef.current, dir);

  // biome-ignore lint/correctness/useExhaustiveDependencies: setOpen only reads the latest props
  useEffect(() => {
    if (!open || sheet) return;
    const layer = {
      root: menuRef,
      onEscape: () => {
        setOpen(false);
        btnRef.current?.focus();
      },
      trapsFocus: false,
    };
    const unregister = registerKeyboardLayer(layer);
    requestAnimationFrame(() => focusMenuItem(menuRef.current, "first"));
    const onDoc = (e: PointerEvent) => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !btnRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDoc);
    return () => {
      unregister();
      document.removeEventListener("pointerdown", onDoc);
    };
  }, [open, sheet]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  };

  // A dialog keeps its own menus: outside it they could not take the focus.
  const layer = (menu: ReactNode) =>
    floating
      ? createPortal(menu, btnRef.current?.closest('dialog, [role="dialog"]') ?? document.body)
      : menu;

  return (
    <div className={cn("relative inline-flex", className)}>
      {trigger({
        ref: btnRef,
        onClick: () => setOpen((o) => !o),
        onKeyDown: (e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        },
        "aria-haspopup": "menu",
        "aria-expanded": open,
        "aria-controls": id,
      })}
      {sheet && (
        <ActionSheet
          open={open}
          onClose={() => setOpen(false)}
          title={sheetTitle ?? label}
          description={sheetDescription}
          label={label}
          items={items}
        />
      )}
      {open &&
        !sheet &&
        layer(
          <div
            ref={menuRef}
            id={id}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            style={floating ? (fixed ?? UNPLACED) : undefined}
            className={cn(
              floating ? "fixed" : "absolute",
              "z-40 max-h-[min(28rem,calc(100dvh-8rem))] min-w-48 max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-menu border border-border bg-surface py-1 shadow-pop",
              !floating && (side === "top" ? "bottom-full mb-1" : "top-full mt-1"),
              !floating && (align === "end" ? "right-0" : "left-0"),
            )}
            onKeyDown={(e) => {
              if (topKeyboardLayer()?.root !== menuRef) return;
              const vim = usePrefs.getState().vimNavigation;
              const delta =
                !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
                  ? verticalNavigationDelta(e.key, vim)
                  : 0;
              if (delta) {
                e.preventDefault();
                e.stopPropagation();
                focusItem(delta as 1 | -1);
              } else if (e.key === "Home") {
                e.preventDefault();
                e.stopPropagation();
                focusItem("first");
              } else if (
                e.key === "End" ||
                (vim && e.key === "G" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)
              ) {
                e.preventDefault();
                e.stopPropagation();
                focusItem("last");
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close();
              } else if (e.key === "Tab") {
                // Tab goes on from the trigger, wherever the menu is drawn.
                close(floating);
              }
            }}
          >
            {items.map((item, i) =>
              item === "separator" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
                <hr key={`sep-${i}`} className="my-1 border-t border-border" />
              ) : "heading" in item ? (
                <div
                  key={item.id}
                  role="presentation"
                  className="px-3 pt-1.5 pb-1 text-xs font-medium text-muted"
                >
                  {item.heading}
                </div>
              ) : (
                // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-checked is only set with the menuitemradio/menuitemcheckbox roles
                <button
                  key={item.id}
                  type="button"
                  role={
                    item.kind === "radio"
                      ? "menuitemradio"
                      : item.kind === "checkbox"
                        ? "menuitemcheckbox"
                        : "menuitem"
                  }
                  aria-checked={item.kind ? !!item.checked : undefined}
                  title={item.description}
                  aria-describedby={item.description ? `${id}-${item.id}-desc` : undefined}
                  disabled={item.disabled}
                  className={cn(
                    "tap flex w-full items-start gap-2 px-3 py-2 text-left text-sm hover:bg-surface-2 focus:bg-surface-2 focus:outline-none disabled:opacity-55",
                    item.danger ? "text-danger" : "text-text",
                  )}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}
                >
                  {item.kind ? (
                    <span aria-hidden className="mt-0.5 size-4 shrink-0">
                      {item.checked && <Check className="size-4" />}
                    </span>
                  ) : (
                    item.icon && <span className="mt-0.5 shrink-0">{item.icon}</span>
                  )}
                  <span className="min-w-0">
                    <span className="block [overflow-wrap:anywhere]">{item.label}</span>
                    {item.hint && <span className="block text-xs text-muted">{item.hint}</span>}
                    {item.description && (
                      <span id={`${id}-${item.id}-desc`} hidden>
                        {item.description}
                      </span>
                    )}
                  </span>
                </button>
              ),
            )}
          </div>,
        )}
    </div>
  );
}

function focusMenuItem(menu: HTMLElement | null, dir: 1 | -1 | "first" | "last"): void {
  const els = [
    ...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []),
  ];
  if (els.length === 0) return;
  const idx = els.indexOf(document.activeElement as HTMLElement);
  let next = 0;
  if (dir === "first") next = 0;
  else if (dir === "last") next = els.length - 1;
  else next = (idx + dir + els.length) % els.length;
  els[next]!.focus();
}
