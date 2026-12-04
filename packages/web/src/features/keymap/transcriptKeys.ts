import { copyText } from "../../components/ui/Copy";
import { visible } from "../palette/navigation";

/** A window event the open transcript answers (scrolling and jumping between prompts). */
export const TRANSCRIPT_EVENT = "pifi:transcript";
export type TranscriptAction =
  | "previousCheckpoint"
  | "nextCheckpoint"
  | "top"
  | "bottom"
  | "pageUp"
  | "pageDown"
  | "halfPageUp"
  | "halfPageDown";

export function dispatchTranscript(action: TranscriptAction): void {
  window.dispatchEvent(new CustomEvent(TRANSCRIPT_EVENT, { detail: { action } }));
}

const ENTRY = "[data-transcript-entry]";

/** The visible transcript's scroll container, if one is on screen. */
export function activeTranscript(): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('main [data-keyboard-scroll="transcript"]')].find(
      visible,
    ) ?? null
  );
}

const entries = (t: HTMLElement): HTMLElement[] =>
  [...t.querySelectorAll<HTMLElement>(ENTRY)].filter(visible);

function focusEntry(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
}

/** Move the entry cursor; scroll first while the current entry runs past the edge. */
export function moveCursor(t: HTMLElement, from: HTMLElement | null, dir: 1 | -1): void {
  const list = entries(t);
  if (list.length === 0) return;
  const box = t.getBoundingClientRect();
  const current = from?.closest<HTMLElement>(ENTRY) ?? null;
  if (!current) {
    const pick =
      dir === 1
        ? list.find((e) => e.getBoundingClientRect().top >= box.top)
        : [...list].reverse().find((e) => e.getBoundingClientRect().bottom <= box.bottom);
    focusEntry(pick ?? (dir === 1 ? list[list.length - 1]! : list[0]!));
    return;
  }
  const r = current.getBoundingClientRect();
  if ((dir === 1 && r.bottom > box.bottom + 8) || (dir === -1 && r.top < box.top - 8)) {
    t.scrollBy({ top: (dir * t.clientHeight) / 3, behavior: "instant" });
    return;
  }
  const next = list[list.indexOf(current) + dir];
  if (next) focusEntry(next);
}

export function firstEntry(t: HTMLElement): void {
  t.scrollTop = 0;
  const first = entries(t)[0];
  if (first) focusEntry(first);
}

export function lastEntry(t: HTMLElement): void {
  const last = entries(t).at(-1);
  if (last) focusEntry(last);
  t.scrollTop = t.scrollHeight;
}

const isOpen = (b: HTMLElement) => b.getAttribute("aria-expanded") === "true";

/** Fold or unfold the entry: its first details, else its first expand button. */
export function fold(entry: HTMLElement, mode: "toggle" | "open" | "close"): boolean {
  const details = entry.querySelector<HTMLDetailsElement>("details");
  if (details) {
    details.open = mode === "toggle" ? !details.open : mode === "open";
    return true;
  }
  const button = entry.querySelector<HTMLElement>("button[aria-expanded]");
  if (!button) return false;
  if (mode === "toggle" || isOpen(button) !== (mode === "open")) button.click();
  return true;
}

export function foldAll(t: HTMLElement, open: boolean): void {
  for (const d of t.querySelectorAll<HTMLDetailsElement>("details")) d.open = open;
  for (const b of t.querySelectorAll<HTMLElement>('[data-testid="tool-row"] button[aria-expanded]'))
    if (isOpen(b) !== open) b.click();
}

/** Thinking blocks or tool output: any open closes them all, else opens them all. */
export function toggleKind(t: HTMLElement, kind: "thinking" | "tools"): void {
  if (kind === "thinking") {
    const all = [...t.querySelectorAll<HTMLDetailsElement>("details[data-thinking]")];
    const open = !all.some((d) => d.open);
    for (const d of all) d.open = open;
    return;
  }
  const all = [
    ...t.querySelectorAll<HTMLElement>('[data-testid="tool-row"] button[aria-expanded]'),
  ];
  const open = !all.some(isOpen);
  for (const b of all) if (isOpen(b) !== open) b.click();
}

export function yankEntry(entry: HTMLElement): void {
  // biome-ignore lint/performance/useDomNodeTextContent: rendered text keeps the line breaks
  void copyText(entry.innerText.trim(), "Message copied");
}
