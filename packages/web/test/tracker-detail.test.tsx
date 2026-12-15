import type { Panel } from "@pifi/protocol";
import { Map as MapIcon } from "lucide-react";
import { describe, expect, it } from "vitest";
import { isQuietTracker, TRACKER_TONE, trackerIconFor } from "../src/features/code/AdapterSlots";

const panel = (detail?: boolean) =>
  ({
    adapterId: "a",
    contribution: { id: "t", placement: "composer.tracker", tracker: { count: "1", detail } },
  }) as unknown as Panel;

describe("isQuietTracker", () => {
  it("is only true when the adapter says the chip opens nothing", () => {
    expect(isQuietTracker(panel(false))).toBe(true);
    expect(isQuietTracker(panel(true))).toBe(false);
    expect(isQuietTracker(panel(undefined))).toBe(false);
    expect(isQuietTracker({ adapterId: "a" } as unknown as Panel)).toBe(false);
  });
});

describe("tracker tone and icon", () => {
  it("maps names to icons and keeps neutral plain", () => {
    expect(trackerIconFor("map")).toBe(MapIcon);
    expect(trackerIconFor(undefined)).toBeNull();
    expect(TRACKER_TONE.neutral).toBe("");
  });
  it("keeps a toned chip outlined like its neighbours", () => {
    for (const [tone, classes] of Object.entries(TRACKER_TONE)) {
      if (tone === "neutral") continue;
      expect(classes).not.toContain("border-transparent");
      expect(classes).toContain(`border-${tone}/30`);
    }
  });
});
