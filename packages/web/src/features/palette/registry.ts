import type { LucideIcon } from "lucide-react";
import { useEffect } from "react";
import { create } from "zustand";
import type { StatusInfo } from "../../components/ui/StatusChip";
import type { ActionId } from "../keymap/actions";

export interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  group:
    | "Sessions"
    | "Issues"
    | "Tasks"
    | "Projects"
    | "Hosts"
    | "Settings"
    | "Actions"
    | "Extensions";
  keywords?: string[];
  activityAt?: string;
  shortcut?: ActionId;
  /** Row icon; defaults to the group's icon. */
  icon?: LucideIcon;
  /** The project's name: the row leads with its letter tile, as in the session list. */
  project?: string;
  /** A session's or task's state, shown on its tile. */
  status?: StatusInfo;
  run: () => void;
  /** Leave the palette open after running (Ask PiFi answers inside it). */
  keepOpen?: boolean;
}

interface PaletteStore {
  open: boolean;
  helpOpen: boolean;
  providers: Record<string, PaletteItem[]>;
  setOpen(open: boolean): void;
  setHelpOpen(open: boolean): void;
  contribute(id: string, items: PaletteItem[]): void;
  withdraw(id: string): void;
}

export const usePalette = create<PaletteStore>()((set) => ({
  open: false,
  helpOpen: false,
  providers: {},
  setOpen: (open) => set({ open }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  contribute: (id, items) => set((s) => ({ providers: { ...s.providers, [id]: items } })),
  withdraw: (id) =>
    set((s) => {
      const { [id]: _gone, ...rest } = s.providers;
      return { providers: rest };
    }),
}));

/** Contribute items to the palette while the calling component is mounted. */
export function useContributePalette(id: string, items: PaletteItem[]): void {
  const contribute = usePalette((s) => s.contribute);
  const withdraw = usePalette((s) => s.withdraw);
  useEffect(() => {
    contribute(id, items);
  });
  useEffect(() => () => withdraw(id), [id, withdraw]);
}
