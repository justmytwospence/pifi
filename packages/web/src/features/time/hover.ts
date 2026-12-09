import { create } from "zustand";

/** The project or host under the pointer, shared by every chart and table on the Time page. */
export const useTimeHover = create<{ key: string | null; set: (key: string | null) => void }>(
  (set) => ({ key: null, set: (key) => set((s) => (s.key === key ? s : { key })) }),
);
