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
  /** A PiFi session's id, for the session switcher; another runtime's session has none. */
  sessionId?: string;
  /** "not in <scope>" when the selected scope would not list it. */
  outside?: string;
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

/** What "Hide names" covers, said wherever it is offered. */
export const SHARING_NOTE =
  "Masks this session list only. Other screens and system notifications are not hidden.";

interface PaletteStore {
  open: boolean;
  /** `sessions`: only the session switcher, with a preview of what each one last said. */
  mode: "commands" | "sessions";
  /** The session list is shown full screen with every name masked. */
  sharing: boolean;
  helpOpen: boolean;
  providers: Record<string, PaletteItem[]>;
  /** Open the command palette, or close whichever is open. */
  setOpen(open: boolean): void;
  openSessions(): void;
  setSharing(sharing: boolean): void;
  setHelpOpen(open: boolean): void;
  contribute(id: string, items: PaletteItem[]): void;
  withdraw(id: string): void;
}

export const usePalette = create<PaletteStore>()((set) => ({
  open: false,
  mode: "commands",
  sharing: false,
  helpOpen: false,
  providers: {},
  setOpen: (open) => set({ open, mode: "commands" }),
  openSessions: () => set({ open: true, mode: "sessions" }),
  setSharing: (sharing) => set({ sharing, open: false, mode: "commands" }),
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
