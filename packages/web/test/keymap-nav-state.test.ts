import type { Session } from "@pifi/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import {
  alternate,
  historyStep,
  markOf,
  popArchived,
  recordArchived,
  recordVisit,
  setMark,
  useNavState,
} from "../src/features/keymap/navState";
import { useSyncStore } from "../src/sync/store";

const put = (ids: string[], archived: string[] = []) =>
  useSyncStore.setState({
    sessions: Object.fromEntries(
      ids.map((id) => [id, { id, archivedAt: archived.includes(id) ? "x" : null } as Session]),
    ),
  });

beforeEach(() => {
  useNavState.setState({ visits: {}, marks: {}, history: [], index: -1, archived: [] });
  put(["a", "b", "c", "d"]);
});

describe("history", () => {
  it("steps back and forward without adding entries", () => {
    for (const id of ["a", "b", "c"]) recordVisit(id);
    expect(historyStep(-1)).toBe("b");
    recordVisit("b");
    expect(useNavState.getState().history).toEqual(["a", "b", "c"]);
    expect(historyStep(1)).toBe("c");
    recordVisit("c");
    expect(historyStep(1)).toBeNull();
  });

  it("drops the forward entries when a new session is opened", () => {
    for (const id of ["a", "b", "c"]) recordVisit(id);
    historyStep(-1);
    recordVisit("b");
    recordVisit("d");
    expect(useNavState.getState().history).toEqual(["a", "b", "d"]);
  });

  it("skips archived and missing sessions", () => {
    for (const id of ["a", "b", "c"]) recordVisit(id);
    put(["a", "c"], ["b"]);
    expect(historyStep(-1)).toBe("a");
  });

  it("names the alternate session without moving", () => {
    for (const id of ["a", "b", "c"]) recordVisit(id);
    expect(alternate()).toBe("b");
    expect(useNavState.getState().index).toBe(2);
  });

  it("remembers when each session was shown", () => {
    recordVisit("a");
    expect(useNavState.getState().visits.a).toBeGreaterThan(0);
  });
});

describe("marks and archived", () => {
  it("keeps one mark per session and per letter", () => {
    setMark("a", "s1");
    setMark("b", "s1");
    expect(markOf("s1")).toBe("b");
    setMark("b", "s2");
    expect(markOf("s1")).toBeNull();
    expect(useNavState.getState().marks).toEqual({ b: "s2" });
  });

  it("reopens the most recently archived first", () => {
    recordArchived("a");
    recordArchived("b");
    expect(popArchived()).toBe("b");
    expect(popArchived()).toBe("a");
    expect(popArchived()).toBeNull();
  });
});
