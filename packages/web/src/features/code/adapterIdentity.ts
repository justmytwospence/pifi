import type { Panel } from "@pifi/protocol";
import { contributionKey } from "@pifi/protocol";

export function adapterTabId(panel: Panel): `adapter:${string}` {
  // Standard Pi text widgets are panels, not adapter contributions. Keep the two ID spaces apart.
  if (!panel.contribution) {
    return `adapter:panel:${encodeURIComponent(JSON.stringify([panel.adapterId, panel.slot]))}`;
  }
  return `adapter:${encodeURIComponent(contributionKey(panel.adapterId, panel.contribution.id))}`;
}

export function adapterCommandName(panel: Panel): string {
  const descriptor = panel.contribution!;
  return descriptor.placement === "slash.command"
    ? `adapter:${panel.adapterId}:${descriptor.name}`
    : "";
}

/** A command's identity includes the descriptor and node, not merely its name. */
export function adapterCommandFingerprint(panel: Panel): string {
  return JSON.stringify([
    panel.sessionId,
    panel.adapterId,
    panel.slot,
    panel.contribution,
    panel.node,
  ]);
}

export function adapterCommandError(
  text: string,
  name: string,
  attachments: number,
): string | null {
  if (attachments) return "Remove attachments before running an adapter command.";
  if (text.trim() !== `/${name}`)
    return "This command uses a form; remove the text after its name.";
  return null;
}
