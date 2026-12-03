import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { VimEngine, type VimMode } from "./vim";

const SKIP_KEYS = new Set([
  "Enter",
  "Tab",
  "Shift",
  "Control",
  "Meta",
  "Alt",
  "CapsLock",
  "Process",
]);
const ARROWS: Record<string, string> = {
  ArrowLeft: "h",
  ArrowDown: "j",
  ArrowUp: "k",
  ArrowRight: "l",
};

/**
 * Modal Vim editing for a controlled textarea (see lib/vim.ts). Call `handleKeyDown` from the
 * textarea's keydown handler; it returns true when Vim consumed the key.
 */
export function useVimTextarea(opts: {
  enabled: boolean;
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (next: string) => void;
}): {
  mode: VimMode | null;
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onFocus: () => void;
  clearHistory: () => void;
} {
  const { enabled, ref, value, onChange } = opts;
  const engine = useRef<VimEngine | null>(null);
  engine.current ??= new VimEngine();
  const [mode, setMode] = useState<VimMode>("insert");
  const pendingSel = useRef<[number, number] | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // biome-ignore lint/correctness/useExhaustiveDependencies: apply the stashed selection once the new value is rendered
  useLayoutEffect(() => {
    const el = ref.current;
    const sel = pendingSel.current;
    if (el && sel) {
      el.setSelectionRange(sel[0], sel[1]);
      pendingSel.current = null;
    }
  }, [value]);

  useEffect(() => {
    if (!enabled) {
      engine.current?.enterInsert();
      setMode("insert");
    }
  }, [enabled]);

  // Outside Insert a click moves the block cursor; in Visual it drops back to Normal.
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const onPointerUp = () => {
      const eng = engine.current;
      if (!eng || eng.mode === "insert") return;
      const out = eng.feed("Escape", false, el.value, el.selectionStart, el.selectionEnd);
      if (eng.mode === "normal" && !out.handled) {
        const [s, e] = VimEngine.block(el.value, Math.min(el.selectionStart, el.value.length));
        el.setSelectionRange(s, e);
      } else el.setSelectionRange(out.selStart, out.selEnd);
      setMode(eng.mode);
    };
    el.addEventListener("pointerup", onPointerUp);
    return () => el.removeEventListener("pointerup", onPointerUp);
  }, [enabled, ref]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      const eng = engine.current;
      const el = ref.current;
      if (!enabled || !eng || !el) return false;
      if (e.nativeEvent.isComposing || e.metaKey || e.altKey || SKIP_KEYS.has(e.key)) return false;
      let key = e.key;
      if (eng.mode !== "insert") {
        if (ARROWS[key]) key = ARROWS[key]!;
        else if (key === "Backspace") key = "h";
      }
      const out = eng.feed(key, e.ctrlKey, el.value, el.selectionStart, el.selectionEnd);
      setMode(eng.mode);
      if (!out.handled) return false;
      e.preventDefault();
      if (out.text !== el.value) {
        pendingSel.current = [out.selStart, out.selEnd];
        onChangeRef.current(out.text);
      } else el.setSelectionRange(out.selStart, out.selEnd);
      return true;
    },
    [enabled, ref],
  );

  return {
    mode: enabled ? mode : null,
    handleKeyDown,
    onFocus: () => {
      engine.current?.enterInsert();
      setMode("insert");
    },
    clearHistory: () => engine.current?.clearHistory(),
  };
}
