import { describe, expect, it } from "vitest";
import { DESTINATIONS, navLayout } from "../src/app/navigation";
import type { ListedRow } from "../src/features/attention/logic";
import type { NavRow } from "../src/features/code/model";
import { feedAttention, feedCounts, feedSections } from "../src/features/feeds/model";
import {
  guardDecision,
  toAttention,
  toChrome,
  toNav,
  toRoute,
  toSessionList,
  withExternalAttention,
  withExternalNav,
  withExternalSessions,
} from "../src/native/bridge";
import { session } from "./fixtures";

const now = new Date("2026-12-19T12:00:00Z");
const row = (id: string, over: Partial<NavRow> = {}): NavRow => ({
  session: session(id, { lastActivityAt: "2026-12-19T11:58:00Z" }),
  name: { primary: `Session ${id}`, context: "storefront · main", header: id },
  attention: false,
  bucket: "idle",
  project: "storefront",
  branch: "main",
  where: null,
  issue: null,
  leaves: false,
  outside: null,
  startedBy: null,
  startedDepth: 0,
  ...over,
});
const model = (over: Record<string, unknown> = {}) =>
  ({
    list: { rows: [row("a")], sections: [] },
    groupBy: "none",
    prefs: {
      filter: "active",
      query: "",
      groupBy: "none",
      sort: "activity",
      showSubagents: false,
      needsInputFirst: true,
    },
    pending: new Map(),
    waiting: new Map(),
    badges: {},
    scopeName: null,
    whereName: null,
    outsideLabel: () => "Not active",
    ready: true,
    canStart: true,
    hydrated: true,
    hosts: [{}],
    projectList: [{}],
    scope: null,
    scopes: {},
    filterOptions: [{ value: "active", label: "Active", count: 1 }],
    ...over,
  }) as never;

describe("toNav", () => {
  it("badges the attention and sessions destinations", () => {
    const nav = toNav(navLayout(), {
      attention: 2,
      sessions: [{ count: 1, tone: "danger" }],
    });
    expect(nav.bar.map((d) => d.id)).toEqual(["code", "projects"]);
    expect(nav.bar[0]!.badge).toEqual({ count: 1, tone: "danger" });
    expect(nav.bar[1]).toMatchObject({ path: DESTINATIONS.projects.to, badge: null });
    expect(nav.more[0]!.badge).toEqual({ count: 2, tone: "danger" });
    expect(nav.more[1]).toMatchObject({ id: "board", badge: null });
  });
});

describe("toSessionList", () => {
  it("one section for an ungrouped list, with the rows' words", () => {
    const list = toSessionList(model(), now);
    expect(list.sections).toHaveLength(1);
    expect(list.sections[0]).toMatchObject({ key: "all", label: "", status: null });
    expect(list.sections[0]!.rows[0]).toMatchObject({
      id: "a",
      path: "/code/a",
      title: "Session a",
      meta: "storefront · main",
      time: "2m",
      archived: false,
    });
    expect(list.emptyTitle).toBeNull();
  });
  it("opens the exact outstanding request and offers only the active home order", () => {
    const waiting = {
      ...row("a"),
      host: "Mac",
      wait: { kind: "input", question: "Continue?", interactionId: "q/1", local: null, since: "" },
    };
    const list = toSessionList(model({ list: { rows: [waiting], sections: [] } }), now);
    expect(list.sections[0]?.rows[0]?.path).toBe("/code/a?interaction=q%2F1");
    expect(list.sorts).toEqual([{ value: "activity", label: "Activity" }]);
    expect(list.groupings).toHaveLength(1);
  });
  it("status sections carry their tone and status", () => {
    const list = toSessionList(
      model({
        groupBy: "status",
        list: {
          rows: [],
          sections: [
            { key: "s:needs_input", label: "Needs input", rows: [row("b", { attention: true })] },
          ],
        },
      }),
      now,
    );
    expect(list.sections[0]).toMatchObject({
      label: "Needs input",
      tone: "warning",
      status: { tone: "warning", glyph: "needs_input" },
    });
    expect(list.sections[0]!.rows[0]!.canClear).toBe(true);
  });
  it("an empty list says why", () => {
    const list = toSessionList(model({ list: { rows: [], sections: [] } }), now);
    expect(list.sections).toEqual([]);
    expect(list.emptyTitle).toBe("No sessions yet");
  });
});

describe("toAttention", () => {
  it("groups in display order with a detail path per row", () => {
    const item = (id: string, reason: string) =>
      ({
        kind: "item",
        key: id,
        group: reason,
        item: {
          id,
          reason,
          summary: `Item ${id}`,
          sessionId: "s1",
          interactionId: null,
          taskId: null,
          projectId: null,
          createdAt: "2026-12-19T11:00:00Z",
          acknowledgedAt: null,
          resolvedAt: null,
          deepLink: "",
          severity: "warning",
          starter: null,
          awaited: false,
          decisions: [],
        },
      }) as unknown as ListedRow<never>;
    const out = toAttention(
      {
        groups: {
          failed: [item("f", "failed")],
          needs_input: [item("n", "needs_input")],
        } as never,
      },
      "open",
      2,
      0,
      {
        project: () => undefined,
        task: () => undefined,
        session: () => undefined,
        interaction: () => undefined,
      },
    );
    expect(out.groups.map((g) => g.key)).toEqual(["needs_input", "failed"]);
    expect(out.groups[0]!.rows[0]).toMatchObject({
      key: "n",
      title: "Item n",
      detailPath: "/attention?item=n",
      sessionPath: "/code/s1",
    });
  });
});

describe("toChrome", () => {
  it("maps menus and leaves out actions drawn in the page", () => {
    const chrome = toChrome({
      title: "x",
      titleText: "Session",
      subtitleText: "Idle",
      back: { label: "Back to chat", onBack: () => undefined },
      actions: [
        {
          id: "more",
          label: "More actions",
          symbol: "ellipsis",
          menu: [
            { id: "a", label: "Rename", onSelect: () => undefined },
            "separator",
            { id: "h", heading: "Pins" },
            { id: "p", label: "Pin", kind: "checkbox", checked: true, onSelect: () => undefined },
          ],
        },
        { id: "node", label: "Filters", node: "x" },
      ],
      tabBar: "hidden",
    });
    expect(chrome).toMatchObject({
      title: "Session",
      subtitle: "Idle",
      back: { label: "Back to chat" },
      tabBar: "hidden",
    });
    expect(chrome.actions).toHaveLength(1);
    expect(chrome.actions[0]!.menu).toEqual([
      { id: "a", label: "Rename", danger: false, disabled: false, checked: null, hint: null },
      { separator: true },
      { heading: "Pins" },
      { id: "p", label: "Pin", danger: false, disabled: false, checked: true, hint: null },
    ]);
  });
  it("a back that is a link is the app's own back", () => {
    expect(toChrome({ title: "S", back: { label: "Back", to: "/code" } }).back).toBeNull();
  });
});

describe("guardDecision", () => {
  const code = { key: "code", path: "/code" };
  const ses = { key: "session:1", path: "/code/1" };
  it("same screen, parent, other screens", () => {
    expect(guardDecision([code, ses], [code, ses])).toBe("allow");
    expect(guardDecision([code, ses], [code])).toBe("pop");
    expect(guardDecision([code, ses], [{ key: "attention", path: "/attention" }])).toBe("open");
    expect(guardDecision([code], [code, ses])).toBe("open");
  });
});

describe("toRoute", () => {
  const nav = { bar: [{ id: "code" }, { id: "board" }] } as unknown as Parameters<
    typeof toRoute
  >[1];
  it("puts a session under its tab and keeps the query", () => {
    expect(toRoute("/code/ses_1?tab=changes#x", nav)).toEqual({
      tab: "code",
      chain: [
        { key: "code", path: "/code" },
        { key: "session:ses_1", path: "/code/ses_1?tab=changes#x" },
      ],
    });
  });
  it("pushes a tab root with a query on that root", () => {
    expect(
      toRoute("/attention?item=a", { bar: [{ id: "attention" }] } as typeof nav).chain,
    ).toEqual([
      { key: "attention", path: "/attention" },
      { key: "/attention?item=a", path: "/attention?item=a" },
    ]);
  });
  it("opens a page outside every stack under More", () => {
    expect(toRoute("/sign-in", nav)).toEqual({
      tab: "more",
      chain: [
        { key: "more", path: "/more" },
        { key: "/sign-in", path: "/sign-in" },
      ],
    });
  });
});

describe("other runtimes' sessions on the bridge", () => {
  const host = { id: "hst_mac", name: "mac" } as never;
  const feeds = [
    {
      hostId: "hst_mac",
      sourceId: "roam",
      label: "Pi Roam",
      origin: null,
      arrivalPrefix: "/at/w/",
      generatedAt: 1,
      partial: false,
      rows: [
        { id: "w1", title: "Garden", status: "idle", touchedAt: 2, waiting: 2 },
        { id: "w2", title: "Reading", status: "working", touchedAt: 3, waiting: 0 },
      ],
    },
  ] as never;
  const hosts = { hst_mac: host };

  it("adds rows and counts only for an app that asks, and says how much they are", () => {
    const nav = toNav(navLayout(), { attention: 2, sessions: [] });
    const ext = withExternalNav(nav, 1);
    expect(nav.more[0]!.badge).toEqual({ count: 2, tone: "danger" });
    expect(ext.more[0]!.badge).toEqual({ count: 3, tone: "danger" });
    expect(ext.externalCount).toBe(1);
    expect("externalCount" in nav).toBe(false);
    // No external attention: the badge is untouched.
    expect(withExternalNav(nav, 0).more[0]!.badge).toEqual({ count: 2, tone: "danger" });
  });

  it("lists them after the managed rows with PiFi's own path, and counts them in the filters", () => {
    const list = toSessionList(model() as never, now);
    const sections = feedSections(feeds, hosts, {
      filter: "active",
      query: "",
      where: null,
      scoped: false,
    });
    const counts = feedCounts(feeds, hosts, { query: "", where: null, scoped: false });
    const ext = withExternalSessions(list, sections, counts);
    expect(ext.external?.map((r) => r.path)).toEqual([
      "/code/external/hst_mac/roam/w1",
      "/code/external/hst_mac/roam/w2",
    ]);
    expect(ext.external?.[0]?.meta).toBe("2 requests waiting on you · Pi Roam on mac");
    const active = (l: typeof list) => l.filters.find((f) => f.value === "active")!.count;
    expect(active(ext)).toBe((active(list) ?? 0) + 2);
    expect(list.external).toBeUndefined();
  });

  it("counts attention once and only shows it under Open", () => {
    const base = { show: "open", openCount: 1, dismissedCount: 0, groups: [] };
    const rows = feedAttention(feeds, hosts);
    const ext = withExternalAttention(base, rows);
    expect(ext).toMatchObject({ openCount: 2, externalCount: 1 });
    expect(ext.external).toHaveLength(1);
    expect(withExternalAttention({ ...base, show: "dismissed" }, rows).external).toEqual([]);
  });
});
