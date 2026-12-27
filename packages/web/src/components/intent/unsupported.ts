import type { Interaction, UINode } from "@pifi/protocol";

export const UNSUPPORTED_FALLBACK_COPY = "This dialog can't be answered from PiFi.";

const LEGACY_TERMINAL_COPY =
  "An extension is showing its own interface in this session's terminal. Open the terminal (pifi tui) to answer it.";
const TERMINAL_COPY = "This dialog can only be answered in the terminal where Pi is running.";

function findDescription(node: UINode): string | null {
  if (node.t === "text") return node.text.trim() || null;
  if (node.t === "section") {
    for (const child of node.children) {
      const description = findDescription(child);
      if (description) return description;
    }
  }
  return null;
}

export function isUnsupported(i: Interaction): boolean {
  return i.state === "unsupported" || i.source.kind === "unsupported_custom";
}

/**
 * What happened, as the host tells it. A terminal-only dialog is local: any actions an older host
 * offers (stop the run, send a message) are not answers to it, so none are shown.
 */
export function unsupportedCopy(i: Pick<Interaction, "presentation">): string {
  const description = findDescription(i.presentation);
  if (description === LEGACY_TERMINAL_COPY) return TERMINAL_COPY;
  return description ?? UNSUPPORTED_FALLBACK_COPY;
}
