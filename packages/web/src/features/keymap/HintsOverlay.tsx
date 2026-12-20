import { useEffect, useState } from "react";
import { registerKeyboardLayer } from "../../components/ui/keyboardLayers";
import { visible } from "../palette/navigation";
import { useHints } from "./overlays";

const ALPHABET = "asdfghjklqwertyuiopzxcvbnm";
const MAX_HINTS = ALPHABET.length * ALPHABET.length;
const SELECTOR =
  "a[href], button, summary, input:not([type=hidden]), textarea, select, [role=button], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [data-keyboard-item], [tabindex]:not([tabindex='-1'])";

interface Hint {
  el: HTMLElement;
  rect: DOMRect;
  label: string;
}

function topmost(el: HTMLElement, rect: DOMRect): boolean {
  const x = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight - 1);
  const hit = document.elementFromPoint(x, y);
  return !!hit && (el === hit || el.contains(hit) || hit.contains(el));
}

/** Clickable things on screen, outermost first, in document order. */
export function collectHints(): { el: HTMLElement; rect: DOMRect }[] {
  const found: { el: HTMLElement; rect: DOMRect }[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(SELECTOR)) {
    if (el.matches(":disabled") || !visible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight) continue;
    if (rect.left > window.innerWidth) continue;
    if (!topmost(el, rect)) continue;
    found.push({ el, rect });
    if (found.length >= MAX_HINTS * 2) break;
  }
  return found
    .filter((h) => !found.some((o) => o.el !== h.el && o.el.contains(h.el)))
    .slice(0, MAX_HINTS);
}

export function labelsFor(n: number): string[] {
  if (n <= ALPHABET.length) return [...ALPHABET].slice(0, n);
  const firsts = Math.ceil(n / ALPHABET.length);
  const out: string[] = [];
  for (let i = 0; i < firsts; i++) for (const b of ALPHABET) out.push(`${ALPHABET[i]}${b}`);
  return out.slice(0, n);
}

/** Vimium-style hints: every clickable thing gets a letter or two; typing them clicks it. */
export function HintsOverlay() {
  const active = useHints((s) => s.active);
  const stop = useHints((s) => s.stop);
  const [hints, setHints] = useState<Hint[]>([]);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (!active) {
      setHints([]);
      setTyped("");
      return;
    }
    const found = collectHints();
    const labels = labelsFor(found.length);
    const list = found.map((h, i) => ({ ...h, label: labels[i]! }));
    setHints(list);
    setTyped("");
    const root = { current: null as HTMLElement | null };
    const unregister = registerKeyboardLayer({ root, onEscape: stop, trapsFocus: false });
    let buffer = "";
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === "Escape") return;
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Backspace") {
        buffer = buffer.slice(0, -1);
        setTyped(buffer);
        return;
      }
      if (e.key.length !== 1 || !/[a-z]/i.test(e.key) || e.ctrlKey || e.altKey || e.metaKey) {
        stop();
        return;
      }
      buffer += e.key.toLowerCase();
      const matches = list.filter((h) => h.label.startsWith(buffer));
      if (matches.length === 0) {
        stop();
        return;
      }
      setTyped(buffer);
      const exact = matches.length === 1 ? matches[0] : undefined;
      if (exact && exact.label === buffer) {
        stop();
        const el = exact.el;
        const isField = el.matches("input, textarea, select, [contenteditable]");
        if (isField) el.focus();
        else {
          el.focus({ preventScroll: true });
          el.click();
        }
      }
    };
    const cancel = () => stop();
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", cancel, true);
    window.addEventListener("resize", cancel);
    window.addEventListener("pointerdown", cancel, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", cancel, true);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("pointerdown", cancel, true);
      unregister();
    };
  }, [active, stop]);

  if (!active) return null;
  return (
    <div aria-hidden data-testid="hints" className="pointer-events-none fixed inset-0 z-[90]">
      {hints
        .filter((h) => h.label.startsWith(typed))
        .map((h) => (
          <span
            key={h.label}
            data-hint={h.label}
            style={{ left: Math.max(0, h.rect.left), top: Math.max(0, h.rect.top) }}
            className="absolute rounded bg-warning px-1 font-mono text-caption leading-4 font-bold text-black shadow"
          >
            {typed && <span className="opacity-40">{typed}</span>}
            {h.label.slice(typed.length)}
          </span>
        ))}
    </div>
  );
}
