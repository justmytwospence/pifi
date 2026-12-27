import { describe, expect, it } from "vitest";
import type { NavRow } from "../src/features/code/model";
import { describeSessionRow, emptyListTitle } from "../src/features/code/sessionListPresentation";
import { session } from "./fixtures";

const now = new Date("2026-12-19T12:00:00Z");
const row = (over: Partial<NavRow> = {}, s = {}): NavRow => ({
  session: session("ses_1", { lastActivityAt: "2026-12-19T11:55:00Z", ...s }),
  name: {
    primary: "Retry declined card payments",
    context: "storefront · checkout-retry",
    header: "x",
  },
  attention: false,
  bucket: "idle",
  project: "storefront",
  branch: "checkout-retry",
  where: null,
  issue: { number: 38, url: "u", title: "Retry" },
  leaves: false,
  outside: null,
  startedBy: null,
  startedDepth: 0,
  ...over,
});
const opts = {
  groupBy: "status" as const,
  pending: null,
  waiting: null,
  badges: [],
  scopeName: null,
  outsideLabel: () => "Not active",
  now,
};

describe("describeSessionRow", () => {
  it("an ordinary row: identity line with the issue and an avatar", () => {
    const v = describeSessionRow(row(), opts);
    expect(v.title).toBe("Retry declined card payments");
    expect(v.meta).toBe("storefront · checkout-retry · #38");
    expect(v.avatar).toBe("storefront");
    expect(v.previewOnLine2).toBe(false);
    expect(v.time).toBe("5m");
  });
  it("a pending question takes line 2, in warning", () => {
    const v = describeSessionRow(row({ attention: true }), {
      ...opts,
      pending: "How many retries?",
    });
    expect(v.status.label).toMatch(/input/i);
    expect(v.previewOnLine2).toBe(true);
    expect(v.previewTone).toBe("warning");
    expect(v.preview).toContain("How many retries?");
  });
  it("a subagent names itself", () => {
    const v = describeSessionRow(row({}, { provenance: "subagent", title: "sub" }), opts);
    expect(v.meta.startsWith("Subagent · storefront")).toBe(true);
  });
  it("pills: no issue, waiting, outside", () => {
    const v = describeSessionRow(row({ leaves: true, outside: "status" }), {
      ...opts,
      waiting: { count: 2, on: "a, b" },
    });
    expect(v.pills.map((p) => p.id)).toEqual(["no-issue", "waiting", "outside"]);
    expect(v.pills[1]!.text).toBe("waiting on 2");
    expect(v.pills[2]!.text).toBe("Not active");
  });
});

describe("a waiting row", () => {
  const waiting = (question: string | null, local: string | null) =>
    ({
      ...row({ attention: true, bucket: "needs_input" }),
      host: "Mac",
      wait: { kind: "input", since: "", question, local, interactionId: null },
    }) as NavRow;
  it("leads with the question and says where it is", () => {
    const v = describeSessionRow(waiting("Allow this change?", null), {
      ...opts,
      pending: "Allow this change?",
    });
    expect(v.title).toBe("Allow this change?");
    expect(v.meta).toBe(`Mac · storefront · checkout-retry · ${row().session.title}`);
    expect(v.showPreview).toBe(false);
  });
  it("says a terminal-only wait needs the local Pi", () => {
    const v = describeSessionRow(waiting(null, "trust prompt"), opts);
    expect(v.title).toBe("Retry declined card payments");
    expect(v.preview).toBe("Local Pi required · trust prompt");
    expect(v.previewOnLine2).toBe(true);
    expect(v.previewTone).toBe("warning");
  });
});

describe("emptyListTitle", () => {
  const base = { query: "", whereName: null, scopeName: null };
  it("names the filter, the place, or the search", () => {
    expect(emptyListTitle({ ...base, filter: "attention" })).toBe("Nothing needs your input");
    expect(emptyListTitle({ ...base, filter: "active" })).toBe("No sessions yet");
    expect(emptyListTitle({ ...base, filter: "archived" })).toBe("No archived sessions");
    expect(emptyListTitle({ ...base, filter: "active", whereName: "laptop" })).toBe(
      "No sessions in laptop",
    );
    expect(emptyListTitle({ ...base, filter: "active", query: "x" })).toBe("No matches");
  });
});
