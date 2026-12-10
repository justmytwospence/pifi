import type { SessionFamilies } from "@pifi/protocol";
import { useEffect } from "react";
import { create } from "zustand";
import { getFamilies } from "./api";
import { NO_FAMILIES } from "./model";

const REFRESH_MS = 20_000;

interface FamiliesState {
  families: SessionFamilies;
  loaded: boolean;
}

const useFamiliesStore = create<FamiliesState>(() => ({ families: NO_FAMILIES, loaded: false }));

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;
/** One early refresh for every component whose signal changed, not one each. */
let soon: ReturnType<typeof setTimeout> | null = null;

function refreshSoon(): void {
  if (soon) clearTimeout(soon);
  soon = setTimeout(() => {
    soon = null;
    void refreshFamilies();
  }, 800);
}

/** Fetch now (one request at a time). A coordinator without the route leaves the last value. */
export function refreshFamilies(): Promise<void> {
  inFlight ??= getFamilies()
    .then((families) => useFamiliesStore.setState({ families, loaded: true }))
    .catch(() => undefined)
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Who waits on whom and the newest returned replies, shared by every component that asks and
 * refreshed while any of them is mounted. `signal` (anything that changes when sessions do)
 * triggers an early refresh: a reply usually comes back right as a session settles.
 */
export function useFamilies(signal?: unknown): SessionFamilies {
  const families = useFamiliesStore((s) => s.families);
  useEffect(() => {
    watchers++;
    if (watchers === 1) {
      void refreshFamilies();
      timer = setInterval(() => void refreshFamilies(), REFRESH_MS);
    }
    return () => {
      watchers--;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  // The signal's change is the trigger.
  useEffect(() => {
    if (signal !== undefined) refreshSoon();
  }, [signal]);
  return families;
}

/** For tests: set what the hook returns without a request. */
export function setFamiliesForTest(families: SessionFamilies): void {
  useFamiliesStore.setState({ families, loaded: true });
}
