import type { Interaction } from "@switchyard/protocol";
import { useEffect } from "react";
import { create } from "zustand";
import { isDocumentPresentation } from "../../components/intent/InteractionCard";
import { usePendingInteractions } from "../../sync/store";

export type DockSize = "peek" | "half" | "full";
const ORDER: readonly DockSize[] = ["peek", "half", "full"];
/** A drag on the dock header this far (px) moves one size up or down. */
export const DOCK_DRAG_PX = 40;

/** The size a dialog opens at: its adapter's hint, else full for a plan or document. */
export function defaultDockSize(
  i: Pick<Interaction, "display" | "kind" | "presentation">,
): DockSize {
  if (i.display === "full") return "full";
  if (i.display === "dock") return "half";
  return i.kind === "plan" || isDocumentPresentation(i.presentation) ? "full" : "half";
}

export interface StoredSize {
  value: DockSize;
  ids: string[];
}

/** The current interaction's size: the user's choice while it was pending then, else its default. */
export function resolveDockSize(
  current: Interaction | undefined,
  stored: StoredSize | null,
): DockSize | null {
  if (!current) return null;
  if (stored?.ids.includes(current.id)) return stored.value;
  return defaultDockSize(current);
}

/** One size up (1) or down (-1), clamped. */
export function stepDockSize(size: DockSize, dir: 1 | -1): DockSize {
  const i = ORDER.indexOf(size) + dir;
  return ORDER[Math.min(ORDER.length - 1, Math.max(0, i))]!;
}

/** Where a released header drag lands: up grows, down shrinks, once it passes DOCK_DRAG_PX. */
export function dragDockSize(size: DockSize, dy: number): DockSize {
  if (dy <= -DOCK_DRAG_PX) return stepDockSize(size, 1);
  if (dy >= DOCK_DRAG_PX) return stepDockSize(size, -1);
  return size;
}

interface Entry {
  selected: string | null;
  size: StoredSize | null;
}
interface DockStore {
  bySession: Record<string, Entry>;
  patch: (sessionId: string, p: Partial<Entry>) => void;
}
export const useDockStore = create<DockStore>((set) => ({
  bySession: {},
  patch: (sessionId, p) =>
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: { ...(s.bySession[sessionId] ?? { selected: null, size: null }), ...p },
      },
    })),
}));

export interface DockController {
  pending: Interaction[];
  current: Interaction | undefined;
  index: number;
  /** null: nothing pending (no dock). */
  size: DockSize | null;
  select: (id: string) => void;
  setSize: (size: DockSize) => void;
}

/** The session's request dock: pending dialogs, the one shown, and its size. */
export function useRequestDock(
  sessionId: string,
  focusInteractionId: string | null,
): DockController {
  const pending = usePendingInteractions(sessionId);
  const entry = useDockStore((s) => s.bySession[sessionId]);
  const patch = useDockStore((s) => s.patch);
  // biome-ignore lint/correctness/useExhaustiveDependencies: apply the deep link when it or the list changes
  useEffect(() => {
    if (focusInteractionId && pending.some((i) => i.id === focusInteractionId)) {
      patch(sessionId, { selected: focusInteractionId });
    }
  }, [focusInteractionId, pending.length]);
  const index = Math.max(
    0,
    pending.findIndex((i) => i.id === entry?.selected),
  );
  const current = pending[index];
  return {
    pending,
    current,
    index,
    size: resolveDockSize(current, entry?.size ?? null),
    select: (id) => patch(sessionId, { selected: id }),
    setSize: (value) => patch(sessionId, { size: { value, ids: pending.map((i) => i.id) } }),
  };
}
