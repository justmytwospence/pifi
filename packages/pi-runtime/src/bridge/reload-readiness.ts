const EVENT = "pi:reload-readiness:v1";

/** Cooperative, synchronous reload exclusion; input contents never leave the terminal. */
export function createReloadReadiness(events: any, now: () => number = Date.now) {
  const requester = Symbol("reload-readiness");
  let lastInput = now();
  let active = false;
  const listener = (probe: any) => {
    if (active && probe?.requester !== requester && typeof probe?.hold === "function") probe.hold();
  };
  const unsubscribe = events?.on?.(EVENT, listener);
  return {
    get active() {
      return active;
    },
    noteInput() {
      lastInput = now();
    },
    held() {
      if (active || now() - lastInput < 5000) return true;
      let held = false;
      let open = true;
      try {
        events?.emit?.(EVENT, {
          requester,
          hold: () => {
            if (open) held = true;
          },
        });
      } catch {
        held = true;
      } finally {
        open = false;
      }
      return held;
    },
    begin() {
      active = true;
      return () => {
        active = false;
      };
    },
    dispose() {
      if (typeof unsubscribe === "function") unsubscribe();
      else events?.off?.(EVENT, listener);
      active = false;
    },
  };
}
