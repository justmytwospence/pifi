import type { DecisionList, DecisionRequest } from "@pifi/protocol";
import type { ConnectionFlags } from "../config.js";
import { ago, type Ctx, connect, printList } from "../context.js";

/** Open decision requests, whoever asked. */
export async function decisionsList(
  ctx: Ctx,
  flags: ConnectionFlags & { json?: boolean },
): Promise<void> {
  const { api } = connect(ctx, flags);
  const { decisions } = await api.get<DecisionList>("/api/decisions");
  const now = new Date().toISOString();
  printList(
    ctx,
    flags.json,
    decisions,
    ["ID", "ASKED", "TITLE", "CHOICES"],
    decisions.map((d) => [
      d.id,
      d.snoozedUntil && d.snoozedUntil > now ? `snoozed until ${d.snoozedUntil}` : ago(d.createdAt),
      d.title,
      d.choices.map((c) => c.id).join(", "),
    ]),
    "No decisions are waiting.",
  );
}

/** Answer a decision request with one of its choices. */
export async function decisionsAnswer(
  ctx: Ctx,
  id: string,
  choice: string,
  flags: ConnectionFlags & { hours?: number },
): Promise<void> {
  const { api } = connect(ctx, flags);
  const d = await api.request<DecisionRequest>(
    "POST",
    `/api/decisions/${encodeURIComponent(id)}/answer`,
    { choice, ...(flags.hours !== undefined ? { hours: flags.hours } : {}) },
  );
  ctx.out(
    d.state === "open" && d.snoozedUntil
      ? `Asked again after ${d.snoozedUntil}: ${d.title}`
      : `Answered "${choice}": ${d.title}`,
  );
}
