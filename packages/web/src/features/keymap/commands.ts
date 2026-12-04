import { useLayoutEffect } from "react";
import { create } from "zustand";

type Handler = (arg?: string) => void;

interface CommandHandlers {
  /** Owner to handlers; the most recently provided owner wins. */
  providers: Record<string, Record<string, Handler>>;
  provide(owner: string, map: Record<string, Handler>): void;
  withdraw(owner: string): void;
}

export const useCommandHandlers = create<CommandHandlers>()((set) => ({
  providers: {},
  provide: (owner, map) =>
    set((s) => {
      const { [owner]: _old, ...rest } = s.providers;
      return { providers: { ...rest, [owner]: map } };
    }),
  withdraw: (owner) =>
    set((s) => {
      const { [owner]: _old, ...rest } = s.providers;
      return { providers: rest };
    }),
}));

/** Let the keyboard run these actions while the calling component is mounted. */
export function useProvideCommands(owner: string, map: Record<string, Handler>): void {
  // Handlers close over the latest render; republish every render, withdraw on unmount.
  useLayoutEffect(() => {
    useCommandHandlers.getState().provide(owner, map);
  });
  useLayoutEffect(() => () => useCommandHandlers.getState().withdraw(owner), [owner]);
}

/** Run a provided command; false when no mounted view offers it. */
export function runCommand(id: string, arg?: string): boolean {
  const owners = Object.values(useCommandHandlers.getState().providers);
  for (let i = owners.length - 1; i >= 0; i--) {
    const h = owners[i]![id];
    if (h) {
      h(arg);
      return true;
    }
  }
  return false;
}

export function hasCommand(id: string): boolean {
  return Object.values(useCommandHandlers.getState().providers).some((o) => o[id]);
}
