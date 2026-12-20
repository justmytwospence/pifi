import type { Location } from "react-router";
import { describe, expect, it } from "vitest";
import { navLayout } from "../src/app/navigation";
import { nextStack, type StackState, tabHref } from "../src/app/stack/model";

const nav = navLayout(undefined, undefined);
let n = 0;
const loc = (pathname: string, search = ""): Location => ({
  pathname,
  search,
  hash: "",
  state: null,
  key: `k${n++}`,
});
const go = (s: StackState | null, p: string) => nextStack(s, loc(p), nav);
const frames = (s: StackState) => s.tabs[0]!.frames.map((f) => f.key);

describe("nextStack", () => {
  it("starts with the deep link's ancestors", () => {
    const s = go(null, "/code/ses_1");
    expect(s.active).toBe("code");
    expect(frames(s)).toEqual(["code", "session:ses_1"]);
    expect(s.tabs[0]!.frames[0]!.location.pathname).toBe("/code");
    expect(s.transition.kind).toBe("none");
  });
  it("push, then pop with the exiting frame", () => {
    const a = go(null, "/code");
    const b = go(a, "/code/ses_1");
    expect(b.transition.kind).toBe("push");
    expect(b.tabs[0]!.frames[0]).toBe(a.tabs[0]!.frames[0]);
    const c = go(b, "/code");
    expect(c.transition.kind).toBe("pop");
    expect(c.exiting?.key).toBe("session:ses_1");
    expect(c.transition.id).toBeGreaterThan(b.transition.id);
  });
  it("replace when the stack changes otherwise", () => {
    const a = go(null, "/code/ses_1");
    const b = go(a, "/code/ses_2");
    expect(b.transition.kind).toBe("replace");
  });
  it("switching tabs keeps each stack", () => {
    const a = go(go(null, "/code"), "/code/ses_1");
    const b = go(a, "/attention");
    expect(b.transition.kind).toBe("tab");
    expect(b.tabs.map((t) => t.tab)).toEqual(["attention", "code"]);
    expect(tabHref(b, "code", "/code")).toBe("/code/ses_1");
    expect(tabHref(b, "attention", "/attention")).toBe("/attention");
    const c = go(b, "/code/ses_1");
    expect(frames(c)).toEqual(["code", "session:ses_1"]);
    expect(c.tabs[0]!.frames[0]).toBe(a.tabs[0]!.frames[0]);
  });
  it("same screen, new query: no transition", () => {
    const a = go(null, "/attention");
    const b = nextStack(a, loc("/attention", "?item=x"), nav);
    expect(b.transition.kind).toBe("none");
    expect(b.transition.id).toBe(a.transition.id);
  });
});
