import type { Presence } from "@switchyard/protocol";

/** Refresh a focus report this often; the coordinator's foreground lease is 45 s. */
const EVERY_MS = 15_000;

/**
 * Report the session focused in this client as being viewed, so a session you watch in herdr
 * or tmux is not marked unread and its notifications stay inline. `focused` returns null while
 * no client is attached or the focused pane shows no session. Reports when the focus changes
 * (`check()`) and every 15 s while something is focused.
 */
export function startFocusPresence(opts: {
  clientId: string;
  send: (presence: Presence) => boolean;
  focused: () => Promise<string | null>;
  log: (line: string) => void;
  /** How often to check without an event (default: the 15 s refresh). */
  pollMs?: number;
}): { check(): void; stop(): void } {
  let last: string | null = null;
  let lastSentAt = 0;
  let stopped = false;
  let running = false;
  let again = false;
  let lastError = "";
  const report = (sessionId: string | null) =>
    opts.send({
      foreground: sessionId !== null,
      interactedAt: null,
      viewing: sessionId ? { sessionId } : null,
      clientId: opts.clientId,
    });
  const check = async (): Promise<void> => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const now = Date.now();
      const sid = await opts.focused().catch((err: Error) => {
        if (err.message !== lastError) opts.log(`focus check failed: ${err.message}`);
        lastError = err.message;
        return null;
      });
      const due = sid !== null && now - lastSentAt >= EVERY_MS - 1000;
      if ((sid !== last || due) && report(sid)) {
        last = sid;
        lastSentAt = now;
      }
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await check();
    }
  };
  const timer = setInterval(() => void check(), opts.pollMs ?? EVERY_MS);
  timer.unref?.();
  void check();
  return {
    check: () => void check(),
    stop() {
      stopped = true;
      clearInterval(timer);
      if (last !== null) report(null);
    },
  };
}
