/**
 * Relay for `pifi.state.v1` events on `pi.events`. Plugins publish structured state under a key;
 * the relay keeps the latest value per key and resends every entry on (re)connect, so state
 * emitted before the socket was up (or before the host agent restarted) still arrives.
 * It imports nothing: the bridge scripts run outside the workspace.
 */
export const PLUGIN_STATE_CHANNEL = "pifi.state.v1";
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function pluginStateRelay(
  events: { on(channel: string, handler: (data: unknown) => void): unknown } | undefined,
  send: (frame: object) => boolean | void,
): { flush(): void } {
  const latest = new Map<string, unknown>();
  const emit = (key: string, value: unknown): void => {
    try {
      send({ type: "plugin_state", key, value });
    } catch {
      // never throw into Pi
    }
  };
  try {
    events?.on?.(PLUGIN_STATE_CHANNEL, (data: unknown) => {
      try {
        if (!data || typeof data !== "object") return;
        const { key, value } = data as { key?: unknown; value?: unknown };
        if (typeof key !== "string" || !KEY.test(key)) return;
        if (value === undefined) latest.delete(key);
        else latest.set(key, value);
        emit(key, value);
      } catch {
        // ignore
      }
    });
  } catch {
    // ignore
  }
  return {
    flush() {
      for (const [key, value] of latest) emit(key, value);
    },
  };
}
