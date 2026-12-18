/**
 * Background and waiting holds on `pi.events`, reported to the host as the `pifi.holds` plugin
 * state. Plugins (pi-bg, pi-subagents) hold a channel with `{ active: true, label?, id? }` while
 * work runs outside the agent's turn and release it with `{ active: false, id? }`; a release
 * without an id ends the oldest hold on that channel (pi-herdr's rule). Each kind listens on two
 * spellings, the herdr one and its PiFi-neutral twin (`agent:*`), which plugins emit together with
 * the same payload: a hold is counted once per id (a hold without one gets its own), and the twin
 * of an event just applied is ignored. The host counts them so an idle session with work in flight
 * is never put to sleep.
 * It imports nothing: the bridge scripts run outside the workspace.
 */
export const HOLD_CHANNELS = {
  background: ["herdr:background", "agent:background"],
  waiting: ["herdr:waiting", "agent:waiting"],
} as const;
export const HOLDS_KEY = "pifi.holds";

type Kind = keyof typeof HOLD_CHANNELS;

export function holdsRelay(
  events: { on(channel: string, handler: (data: unknown) => void): unknown } | undefined,
  send: (frame: object) => unknown,
): { flush(): void } {
  /** Hold ids per kind, oldest first (a Set keeps insertion order). */
  const holds: Record<Kind, Set<string>> = { background: new Set(), waiting: new Set() };
  /** The payload last applied per kind and the channel it came on, to skip its twin. */
  const lastEvent: Record<Kind, { data: object; channel: string } | null> = {
    background: null,
    waiting: null,
  };
  let next = 0;
  let last: string | undefined;
  const value = () =>
    holds.background.size + holds.waiting.size === 0
      ? undefined
      : { background: holds.background.size, waiting: holds.waiting.size };
  const emit = (): void => {
    try {
      send({ type: "plugin_state", key: HOLDS_KEY, value: value() });
    } catch {
      // never throw into Pi
    }
  };
  const apply = (kind: Kind, channel: string, data: unknown): void => {
    if (data && typeof data === "object") {
      const prev = lastEvent[kind];
      if (prev && prev.data === data && prev.channel !== channel) {
        // The other spelling of the event just applied.
        lastEvent[kind] = null;
        return;
      }
      lastEvent[kind] = { data, channel };
    }
    const event = (data && typeof data === "object" ? data : {}) as {
      active?: unknown;
      id?: unknown;
    };
    const id = typeof event.id === "string" ? event.id : undefined;
    const set = holds[kind];
    if (event.active === true) set.add(id ?? `#${++next}`);
    else {
      const gone = id !== undefined ? id : set.values().next().value;
      if (gone === undefined || !set.delete(gone)) return;
    }
    const now = JSON.stringify(value() ?? null);
    if (now === last) return;
    last = now;
    emit();
  };
  for (const kind of Object.keys(HOLD_CHANNELS) as Kind[]) {
    for (const channel of HOLD_CHANNELS[kind]) {
      try {
        events?.on?.(channel, (data: unknown) => {
          try {
            apply(kind, channel, data);
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore
      }
    }
  }
  return {
    flush() {
      if (value() !== undefined) emit();
    },
  };
}
