import type { Session } from "@pifi/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import {
  alternate,
  canStep,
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
  useNavState.setState({ visits: {}, marks: {}, history: [], keys: [], index: -1, archived: [] });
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

  it("moves its cursor with the browser's Back and Forward", () => {
    recordVisit("a", "PUSH", "k1");
    recordVisit("b", "PUSH", "k2");
    recordVisit("a", "PUSH", "k3");
    recordVisit("b", "POP", "k2");
    expect(useNavState.getState()).toMatchObject({ history: ["a", "b", "a"], index: 1 });
    recordVisit("a", "POP", "k1");
    expect(useNavState.getState().index).toBe(0);
    recordVisit("a", "POP", "k3");
    expect(useNavState.getState().index).toBe(2);
  });

  it("knows the browser entry a step made, and the views of one session", () => {
    recordVisit("a", "PUSH", "k1");
    recordVisit("b", "PUSH", "k2");
    recordVisit("b", "PUSH", "k2-tab");
    historyStep(-1);
    recordVisit("a", "PUSH", "k3");
    recordVisit("b", "POP", "k2-tab");
    expect(useNavState.getState()).toMatchObject({ history: ["a", "b"], index: 1 });
    recordVisit("a", "POP", "k3");
    expect(useNavState.getState().index).toBe(0);
  });

  it("does not add a session again when the browser left it before it was drawn", () => {
    recordVisit("a", "PUSH", "k1");
    recordVisit("b", "PUSH", "k2");
    // Stepped back to a (k3), and the browser's Back came before that page recorded itself.
    historyStep(-1);
    recordVisit("b", "POP", "k2");
    recordVisit("a", "POP", "k3");
    expect(useNavState.getState()).toMatchObject({ history: ["a", "b"], index: 0 });
    expect(historyStep(1)).toBe("b");
    recordVisit("b", "PUSH", "k4");
    recordVisit("a", "POP", "k3");
    expect(useNavState.getState().index).toBe(0);
  });

  it("keeps what is ahead when the open session shows another view", () => {
    recordVisit("a", "PUSH", "k1");
    recordVisit("b", "PUSH", "k2");
    historyStep(-1);
    recordVisit("a", "PUSH", "k3");
    recordVisit("a", "PUSH", "k4");
    expect(historyStep(1)).toBe("b");
  });

  it("says whether a step goes anywhere", () => {
    for (const id of ["a", "b"]) recordVisit(id);
    expect([canStep(-1), canStep(1)]).toEqual([true, false]);
    put(["b"]);
    expect(canStep(-1)).toBe(false);
  });

  it("keeps the newest hundred entries and their browser keys together", () => {
    put(Array.from({ length: 120 }, (_, i) => `s${i}`));
    for (let i = 0; i < 120; i++) recordVisit(`s${i}`, "PUSH", `k${i}`);
    const s = useNavState.getState();
    expect(s.history).toHaveLength(100);
    recordVisit("s60", "POP", "k60");
    expect(useNavState.getState().index).toBe(40);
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
