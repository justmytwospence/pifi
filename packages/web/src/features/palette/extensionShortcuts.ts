import { create } from "zustand";

export interface ExtensionShortcut {
  title: string;
  keys: string;
  /** Run it (the leader menu's Extensions group). */
  run?: () => void;
}

/** The keys the open session's extensions bind (`adapter.ui.v4`), for the help overlay. */
export const useExtensionShortcuts = create<{ shortcuts: ExtensionShortcut[] }>()(() => ({
  shortcuts: [],
}));

/** `shift+tab` as `Shift+Tab`, `ctrl+s` as `Ctrl+S` (or the Mac symbols). */
export function formatExtensionKeys(keys: string, mac: boolean): string {
  return keys
    .split("+")
    .map((part) => {
      if (part === "ctrl") return mac ? "⌃" : "Ctrl";
      if (part === "alt") return mac ? "⌥" : "Alt";
      if (part === "meta") return mac ? "⌘" : "Meta";
      if (part === "shift") return mac ? "⇧" : "Shift";
      return part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1);
    })
    .join(mac ? "" : "+");
}
