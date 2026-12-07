import type { Overlap } from "@pifi/protocol";
import { useEffect, useState } from "react";
import { getOverlaps } from "./api";

const REFRESH_MS = 60_000;

/** The project overlaps the coordinator derived; refreshed while the Board is mounted. */
export function useOverlaps(): Overlap[] {
  const [overlaps, setOverlaps] = useState<Overlap[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      getOverlaps(controller.signal)
        .then(setOverlaps)
        // A coordinator without overlaps (older) or a failed refresh shows none.
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  return overlaps;
}
