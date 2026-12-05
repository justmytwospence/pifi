import type { Panel } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { composerRow } from "../src/features/code/AdapterSlots";
import {
  adapterCommandError,
  adapterCommandFingerprint,
  adapterCommandName,
  adapterTabId,
} from "../src/features/code/adapterIdentity";
import { contributionsForSession } from "../src/sync/store";

const panel = (sessionId: string, adapterId: string, id: string, order = 0): Panel => ({
  sessionId,
  adapterId,
  slot: `@slot/${id}`,
  title: id,
  node: { t: "text", text: id },
  mobileFallback: id,
  webRenderer: false,
  updatedAt: "2026-01-01T00:00:00Z",
  contribution: { id, placement: "palette.item", actionId: "run", order },
});

describe("session-scoped adapter contributions", () => {
  it("sorts by order, adapter and ID without collapsing identical IDs or leaking sessions", () => {
    const items = [
      panel("one", "b", "same"),
      panel("one", "a", "z"),
      panel("one", "a", "same"),
      panel("one", "a", "first", -2),
      panel("two", "a", "same"),
    ];
    const state = Object.fromEntries(items.map((p, i) => [i, p]));
    expect(
      contributionsForSession(state, "one").map((p) => `${p.adapterId}:${p.contribution?.id}`),
    ).toEqual(["a:first", "a:same", "a:z", "b:same"]);
    expect(contributionsForSession(state, "two")).toHaveLength(1);
    expect(contributionsForSession(state, null)).toEqual([]);
    expect(adapterTabId(items[0]!)).not.toBe(adapterTabId(items[2]!)); // adapter identities stay distinct
  });

  it("keeps command identities and invalidates changed descriptors", () => {
    const p = {
      ...panel("one", "my-adapter", "form"),
      contribution: {
        id: "form",
        placement: "slash.command" as const,
        actionId: "save",
        name: "note",
      },
    };
    expect(adapterCommandName(p)).toBe("adapter:my-adapter:note");
    expect(adapterCommandFingerprint(p)).not.toBe(
      adapterCommandFingerprint({ ...p, node: { t: "text", text: "changed" } }),
    );
    expect(
      adapterCommandError("/adapter:my-adapter:note", "adapter:my-adapter:note", 0),
    ).toBeNull();
    expect(
      adapterCommandError("/adapter:my-adapter:note extra", "adapter:my-adapter:note", 0),
    ).toContain("uses a form");
    expect(adapterCommandError("/adapter:my-adapter:note", "adapter:my-adapter:note", 1)).toContain(
      "Remove attachments",
    );
  });
});

describe("the row above the composer", () => {
  const tracker = (
    id: string,
    role: "activity" | "control" | "metric",
    order?: number,
    status?: "running" | "error" | "idle",
  ): Panel => ({
    ...panel("one", "a", id),
    contribution: {
      id,
      placement: "composer.tracker",
      ...(order !== undefined ? { order } : {}),
      tracker: { role, ...(status ? { status } : {}) },
    },
  });
  const pill = (id: string, order?: number): Panel => ({
    ...panel("one", "a", id),
    contribution: { id, placement: "composer.pill", ...(order !== undefined ? { order } : {}) },
  });
  const ids = (trackers: Panel[], pills: Panel[]) =>
    composerRow(trackers, pills).map((x) => x.panel.contribution?.id);

  it("keeps controls, work, metrics and pills, the most urgent work first, without an order", () => {
    expect(
      ids(
        [
          tracker("metric", "metric"),
          tracker("idle", "activity", undefined, "idle"),
          tracker("failed", "activity", undefined, "error"),
          tracker("mode", "control"),
        ],
        [pill("pill")],
      ),
    ).toEqual(["mode", "failed", "idle", "metric", "pill"]);
  });

  it("puts each item by its own order across kinds, even within one plugin", () => {
    expect(
      ids(
        [
          tracker("mode", "control", 5),
          tracker("jobs", "activity", -10, "idle"),
          tracker("cost", "metric", 0),
          tracker("failed", "activity", 0, "error"),
        ],
        [pill("note", -20)],
      ),
    ).toEqual(["note", "jobs", "failed", "cost", "mode"]);
  });
});
