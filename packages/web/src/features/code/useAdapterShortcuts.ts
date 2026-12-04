import type { ActionEffects, Panel } from "@pifi/protocol";
import { useEffect, useMemo, useRef } from "react";
import { hasKeyboardLayer } from "../../components/ui/keyboardLayers";
import { currentKeymap } from "../keymap/keymap";
import { chordId, parseChord } from "../keymap/keys";
import { isMac } from "../keymap/platform";
import { useExtensionShortcuts } from "../palette/extensionShortcuts";
import { useAdapterSlot } from "./AdapterSlots";
import type { useAdapterActionRunner } from "./adapterActions";
import type { SessionContext } from "./hooks";

export interface ParsedKeys {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export function parseKeys(keys: string): ParsedKeys {
  const parts = keys.split("+");
  const key = parts.pop() ?? "";
  return {
    ctrl: parts.includes("ctrl"),
    alt: parts.includes("alt"),
    shift: parts.includes("shift"),
    meta: parts.includes("meta"),
    key,
  };
}

/** Whether PiFi lets an extension bind these keys. */
export function allowedKeys(keys: string): boolean {
  const p = parseKeys(keys);
  const chord = parseChord(keys, isMac());
  const canonical = chord ? chordId(chord) : "";
  if (currentKeymap().reservedChords.has(canonical)) return false;
  if (["enter", "escape"].includes(p.key) && !p.ctrl && !p.alt && !p.meta) return false;
  if (!p.ctrl && !p.alt && !p.meta) return canonical === "shift+tab";
  return true;
}

/** The key an event is for: the physical letter or digit (Option changes `key` on a Mac). */
function eventKey(e: KeyboardEvent): string {
  if (e.code?.startsWith("Key")) return e.code.slice(3).toLowerCase();
  if (e.code?.startsWith("Digit")) return e.code.slice(5);
  if (e.key === " ") return "space";
  return e.key.toLowerCase();
}

export function matchesKeys(e: KeyboardEvent, p: ParsedKeys): boolean {
  return (
    e.ctrlKey === p.ctrl &&
    e.altKey === p.alt &&
    e.shiftKey === p.shift &&
    e.metaKey === p.meta &&
    eventKey(e) === p.key
  );
}

/**
 * Binds the open session's `keyboard.shortcut` contributions (`adapter.ui.v4`) to their actions.
 * Works while the composer is focused, like the terminal's own keys; yields to overlays and to
 * terminals.
 */
export function useAdapterShortcuts(
  ctx: SessionContext,
  runner: ReturnType<typeof useAdapterActionRunner>,
): void {
  const panels = useAdapterSlot(ctx.session.id, "keyboard.shortcut");
  const bound = useMemo(
    () =>
      panels.flatMap((panel) => {
        const keys = panel.contribution?.keys;
        const action = panel.node?.t === "actions" ? panel.node.actions[0] : undefined;
        if (!keys || !action || !allowedKeys(keys)) {
          if (keys)
            console.warn(`PiFi refused the extension shortcut "${keys}": PiFi uses that key.`);
          return [];
        }
        const effects: ActionEffects = {
          ...(action.insert !== undefined ? { insert: action.insert } : {}),
          ...(action.takeDraft !== undefined ? { takeDraft: action.takeDraft } : {}),
          ...(action.openPanel !== undefined ? { openPanel: action.openPanel } : {}),
        };
        return [{ panel, title: panel.title, keys, parsed: parseKeys(keys), action, effects }];
      }),
    [panels],
  );
  const state = useRef({ bound, runner, readOnly: false });
  state.current = {
    bound,
    runner,
    readOnly: ctx.session.readOnly || ctx.session.archivedAt !== null,
  };

  useEffect(() => {
    useExtensionShortcuts.setState({
      shortcuts: bound.map((b) => ({
        title: b.title,
        keys: b.keys,
        run: () => {
          const { runner: r, readOnly } = state.current;
          if (!readOnly && b.action.disabled !== true)
            void r.run(b.panel as Panel, b.action.id, b.effects);
        },
      })),
    });
    return () => useExtensionShortcuts.setState({ shortcuts: [] });
  }, [bound]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { bound: list, runner: r, readOnly } = state.current;
      if (list.length === 0 || readOnly || e.isComposing || e.repeat) return;
      if (hasKeyboardLayer()) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest(".xterm, iframe, [data-keyboard-ignore]")) return;
      const hit = list.find((b) => matchesKeys(e, b.parsed));
      if (!hit || hit.action.disabled === true) return;
      e.preventDefault();
      e.stopPropagation();
      void r.run(hit.panel as Panel, hit.action.id, hit.effects);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
