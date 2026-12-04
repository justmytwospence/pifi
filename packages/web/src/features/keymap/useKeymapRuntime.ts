import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { hasKeyboardLayer } from "../../components/ui/keyboardLayers";
import { usePrefs } from "../../prefs";
import { focusComposerWhenReady } from "../palette/navigation";
import type { ActionId } from "./actions";
import { keymapStore, useKeymap } from "./keymap";
import { chordId, eventChord, eventToken } from "./keys";
import { useAltHeld } from "./overlays";
import { runAction } from "./runAction";

const ALT_BADGE_MS = 250;
const SEQUENCE_MS = 800;
const LIST_KEYS = new Set(["ctrl+j", "ctrl+k", "ctrl+n", "ctrl+p"]);
const ACTIVATABLE =
  "button, summary, input, select, [role='button'], [role='tab'], [role='checkbox'], [role='switch'], [role='radio'], [role='menuitem'], [role='option']";

function editable(target: Element | null): boolean {
  return !!target?.closest(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
  );
}

/** One pair of window keydown listeners for every keyboard shortcut: chords, then vim keys. */
export function useKeymapRuntime(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const keymap = useKeymap();

  useEffect(() => {
    keymapStore.setState({ keymap });
  }, [keymap]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: route changes reset an unfinished sequence
  useEffect(() => {
    let pending: string[] = [];
    let pendingAt = 0;
    let altTimer: ReturnType<typeof setTimeout> | null = null;
    const reset = () => {
      pending = [];
    };
    const clearAlt = () => {
      if (altTimer) clearTimeout(altTimer);
      altTimer = null;
      if (useAltHeld.getState().held) useAltHeld.setState({ held: false });
    };

    const onCapture = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.key === "Process") return;
      if (e.key === "Alt") {
        if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey && !altTimer)
          altTimer = setTimeout(() => useAltHeld.setState({ held: true }), ALT_BADGE_MS);
        return;
      }
      clearAlt();
      if (hasKeyboardLayer()) return;
      const id = chordId(eventChord(e));
      const action = keymap.global.get(id);
      if (!action) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const mod = e.altKey || e.metaKey;
      if (target?.closest(".xterm, iframe, [data-keyboard-ignore]")) {
        if (!mod && action !== "app.palette") return;
      } else if (editable(target) && !mod) {
        const ok = target?.closest("[data-keyboard-composer], [data-keyboard-search]");
        if (!ok) return;
        if (LIST_KEYS.has(id) && target?.closest("[data-keyboard-list-open]")) return;
      }
      reset();
      e.preventDefault();
      e.stopPropagation();
      runAction(action as ActionId, { navigate, target });
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.key === "Process") {
        reset();
        return;
      }
      if (hasKeyboardLayer()) {
        reset();
        return;
      }
      const target = e.target instanceof HTMLElement ? e.target : null;
      const terminal = !!target?.closest(".xterm, iframe, [data-keyboard-ignore]");
      if (e.key === "Escape") {
        reset();
        if (target && editable(target) && !terminal) {
          e.preventDefault();
          (
            target.closest<HTMLElement>("[data-keyboard-pane], [data-keyboard-scope]") ??
            document.querySelector<HTMLElement>("main")
          )?.focus({ preventScroll: true });
        }
        return;
      }
      if (!usePrefs.getState().vimNavigation || terminal || editable(target)) {
        reset();
        return;
      }
      // Enter on a session row opens it (the link does that) and lands in its prompt.
      const opens = target?.closest<HTMLElement>("[data-keyboard-opens-composer]");
      if (
        opens &&
        e.key === "Enter" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.repeat
      ) {
        reset();
        const sid = opens.dataset.keyboardOpensComposer;
        if (sid) focusComposerWhenReady(sid);
        return;
      }
      // A focused control owns its own keys unless it is a marked primary navigation item.
      if (
        target?.closest("[role='radio'], [role='slider'], [role='switch'], [data-keyboard-ignore]")
      ) {
        reset();
        return;
      }
      const onControl = !!target?.closest("a, button, [role='button']");
      const isItem = !!target?.closest("[data-keyboard-item]");
      if (onControl && !isItem && ["j", "k", "h", "l", "G"].includes(e.key)) {
        reset();
        return;
      }
      if (e.key === " " && target?.closest(ACTIVATABLE) && !isItem) {
        reset();
        return;
      }
      if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return;
      if (e.altKey || e.metaKey) {
        reset();
        return;
      }
      if (e.shiftKey && e.key.length > 1) {
        reset();
        return;
      }

      const token = eventToken(e);
      const now = Date.now();
      if (pending.length > 0 && now - pendingAt > SEQUENCE_MS) reset();

      const last = pending[pending.length - 1];
      const markEntry = last ? keymap.normal.get(last) : undefined;
      if (
        pending.length === 1 &&
        markEntry &&
        typeof markEntry === "object" &&
        /^[a-z]$/.test(token)
      ) {
        reset();
        e.preventDefault();
        runAction(markEntry.prefix, { navigate, target, arg: token });
        return;
      }

      const seq = [...pending, token].join(" ");
      const entry = keymap.normal.get(seq);
      if (entry && typeof entry === "object") {
        pending = [token];
        pendingAt = now;
        e.preventDefault();
        return;
      }
      if (entry) {
        reset();
        if (runAction(entry, { navigate, target })) e.preventDefault();
        return;
      }
      if (keymap.normalPrefixes.has(seq)) {
        pending = [...pending, token];
        pendingAt = now;
        e.preventDefault();
        return;
      }
      reset();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") clearAlt();
    };
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("focusin", reset);
    window.addEventListener("pointerdown", reset);
    window.addEventListener("blur", reset);
    window.addEventListener("blur", clearAlt);
    document.addEventListener("visibilitychange", clearAlt);
    return () => {
      clearAlt();
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("focusin", reset);
      window.removeEventListener("pointerdown", reset);
      window.removeEventListener("blur", reset);
      window.removeEventListener("blur", clearAlt);
      document.removeEventListener("visibilitychange", clearAlt);
    };
  }, [navigate, pathname, keymap]);
}
