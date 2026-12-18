/**
 * Background and waiting holds on `pi.events`, reported to the host as the `pifi.holds` plugin
 * state. Plugins (pi-bg, pi-subagents) hold a channel with `{ active: true, label?, id? }` while
 * work runs outside the agent's turn and release it with `{ active: false, id? }`; a release
 * without an id ends the oldest hold on that channel (pi-herdr's rule). The host counts them so an
 * idle session with work in flight is never put to sleep.
 * It imports nothing: the bridge scripts run outside the workspace.
 */
export const HOLD_CHANNELS = { background: "herdr:background", waiting: "herdr:waiting" } as const;
export const HOLDS_KEY = "pifi.holds";

type Kind = keyof typeof HOLD_CHANNELS;

export function holdsRelay(
  events: { on(channel: string, handler: (data: unknown) => void): unknown } | undefined,
  send: (frame: object) => unknown,
): { flush(): void } {
  const holds: Record<Kind, string[]> = { background: [], waiting: [] };
  let next = 0;
  let last: string | undefined;
  const value = () =>
    holds.background.length + holds.waiting.length === 0
      ? undefined
      : { background: holds.background.length, waiting: holds.waiting.length };
  const emit = (): void => {
    try {
      send({ type: "plugin_state", key: HOLDS_KEY, value: value() });
    } catch {
      // never throw into Pi
    }
  };
  const apply = (kind: Kind, data: unknown): void => {
    const event = (data && typeof data === "object" ? data : {}) as {
      active?: unknown;
      id?: unknown;
    };
    const id = typeof event.id === "string" ? event.id : undefined;
    const list = holds[kind];
    if (event.active === true) list.push(id ?? `#${++next}`);
    else {
      const i = id !== undefined ? list.indexOf(id) : list.length > 0 ? 0 : -1;
      if (i < 0) return;
      list.splice(i, 1);
    }
    const now = JSON.stringify(value() ?? null);
    if (now === last) return;
    last = now;
    emit();
  };
  for (const kind of Object.keys(HOLD_CHANNELS) as Kind[]) {
    try {
      events?.on?.(HOLD_CHANNELS[kind], (data: unknown) => {
        try {
          apply(kind, data);
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
  }
  return {
    flush() {
      if (value() !== undefined) emit();
    },
  };
}
