import type { Store } from "./store.js";

/** A client not seen (nor created or bound) for this long is forgotten by the hourly sweep. */
export const CLIENT_FORGET_DAYS = 30;

/**
 * Forget clients whose daemon has not reported for `CLIENT_FORGET_DAYS`: a multiplexer session
 * that is gone, with its binding (as Forget in Settings > Clients does). A running daemon reports at
 * least every few minutes, and one bound but never seen yet counts from when it was bound. Returns
 * the ids it forgot.
 */
export function forgetStaleClients(store: Store, now = store.now().getTime()): string[] {
  const cutoff = now - CLIENT_FORGET_DAYS * 86_400_000;
  const forgotten: string[] = [];
  for (const c of store.clients.list()) {
    const seen = Math.max(
      Date.parse(c.lastSeenAt) || 0,
      Date.parse(c.createdAt) || 0,
      c.bindingSetAt ? Date.parse(c.bindingSetAt) || 0 : 0,
    );
    if (seen >= cutoff) continue;
    store.deleteClient(c.id);
    forgotten.push(c.id);
  }
  return forgotten;
}
