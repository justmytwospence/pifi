import { create } from "zustand";

/** The Space leader menu. */
export const useLeader = create<{
  isOpen: boolean;
  path: "root" | "g" | "x";
  open: () => void;
  close: () => void;
  setPath: (p: "root" | "g" | "x") => void;
}>()((set) => ({
  isOpen: false,
  path: "root",
  open: () => set({ isOpen: true, path: "root" }),
  close: () => set({ isOpen: false, path: "root" }),
  setPath: (path) => set({ path }),
}));

/** The `f` link hints. */
export const useHints = create<{ active: boolean; start: () => void; stop: () => void }>()(
  (set) => ({
    active: false,
    start: () => set({ active: true }),
    stop: () => set({ active: false }),
  }),
);

/** True while Alt has been held for a moment, so the sidebar can show its digits. */
export const useAltHeld = create<{ held: boolean }>()(() => ({ held: false }));
