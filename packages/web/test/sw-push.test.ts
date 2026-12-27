import { describe, expect, it } from "vitest";
import {
  afterClick,
  appPath,
  FALLBACK_PUSH,
  groupedShow,
  isNewerBadge,
  MAX_MEMBERS,
  parsePushData,
  pruneFamily,
  refreshNotice,
  serialQueue,
  settledNotice,
  settleInFamily,
  type TrayNotice,
} from "../src/swPush";

const json = (v: unknown) => ({
  json: () => v,
  text: () => JSON.stringify(v),
});
const text = (t: string) => ({
  json: (): unknown => {
    throw new SyntaxError("not json");
  },
  text: () => t,
});

describe("parsePushData timestamp and badge", () => {
  it("passes numbers through on show and clear and drops anything else", () => {
    expect(
      parsePushData(
        json({ type: "show", title: "t", body: "b", tag: "x", url: "/", timestamp: 5, badge: 2 }),
      ),
    ).toEqual({
      type: "show",
      title: "t",
      body: "b",
      tag: "x",
      url: "/",
      renotify: false,
      timestamp: 5,
      badge: 2,
    });
    expect(parsePushData(json({ type: "clear", tag: "x", badge: 0 }))).toEqual({
      type: "clear",
      tag: "x",
      badge: 0,
    });
    expect(parsePushData(json({ type: "clear", tag: "x", reason: "seen" }))).toEqual({
      type: "clear",
      tag: "x",
      reason: "seen",
    });
    expect(parsePushData(json({ type: "clear", tag: "x", reason: "other" }))).toEqual({
      type: "clear",
      tag: "x",
    });
    expect(
      parsePushData(
        json({
          type: "show",
          title: "t",
          body: "b",
          tag: "x",
          url: "/",
          timestamp: "5",
          badge: "2",
        }),
      ),
    ).toEqual({ type: "show", title: "t", body: "b", tag: "x", url: "/", renotify: false });
  });
});

describe("parsePushData", () => {
  it("shows the fallback when there is no data", () => {
    expect(parsePushData(null)).toEqual(FALLBACK_PUSH);
  });

  it("shows invalid JSON as plain text", () => {
    expect(parsePushData(text("Build finished"))).toEqual({
      ...FALLBACK_PUSH,
      body: "Build finished",
    });
    expect(parsePushData(text(""))).toEqual(FALLBACK_PUSH);
  });

  it("falls back for an unknown type or a malformed show", () => {
    expect(parsePushData(json({ type: "mystery" }))).toEqual(FALLBACK_PUSH);
    expect(parsePushData(json(null))).toEqual(FALLBACK_PUSH);
    expect(parsePushData(json({ type: "show", title: "t", body: 1, tag: "x", url: "/" }))).toEqual(
      FALLBACK_PUSH,
    );
    expect(parsePushData(json({ type: "clear" }))).toEqual(FALLBACK_PUSH);
  });

  it("parses a valid show and a clear", () => {
    expect(
      parsePushData(
        json({
          type: "show",
          title: "Q",
          body: "b",
          tag: "ses_1",
          url: "/code/ses_1",
          renotify: true,
        }),
      ),
    ).toEqual({
      type: "show",
      title: "Q",
      body: "b",
      tag: "ses_1",
      url: "/code/ses_1",
      renotify: true,
    });
    expect(parsePushData(json({ type: "clear", tag: "ses_1" }))).toEqual({
      type: "clear",
      tag: "ses_1",
    });
    expect(
      parsePushData(json({ type: "clear", tag: "ses_1", title: "T", body: "B", url: "/code/1" })),
    ).toEqual({ type: "clear", tag: "ses_1", title: "T", body: "B", url: "/code/1" });
  });
});

describe("settledNotice", () => {
  it("quietly shows the session's latest words under the same tag", () => {
    const n = settledNotice(
      "session-ses_1",
      { title: "Shop · Fruit", body: "Needs input: Pick a fruit", data: { url: "/code/ses_1" } },
      { title: "Shop · Fruit", body: "Picked a mango.", url: "/code/ses_1" },
    );
    expect(n.title).toBe("Shop · Fruit");
    expect(n.options).toEqual({
      tag: "session-ses_1",
      silent: true,
      renotify: false,
      body: "Picked a mango.",
      data: { url: "/code/ses_1", resolved: true },
    });
  });

  it("keeps what it said when the coordinator sends nothing new", () => {
    const n = settledNotice("t", { title: "Q", body: "b", data: { url: "/code/x" } }, {});
    expect(n.title).toBe("Q");
    expect(n.options.body).toBe("b");
    expect(n.options.data).toEqual({ url: "/code/x", resolved: true });
    const none = settledNotice("t", null, {});
    expect(none.title).toBe("PiFi");
    expect(none.options.data.url).toBe("/attention");
    expect(
      settledNotice("t", { title: "x", body: "", data: { url: 5 } }, {}).options.data.url,
    ).toBe("/attention");
  });

  it("never says Seen or Resolved", () => {
    const n = settledNotice("t", { title: "Q", body: "b", data: null }, {});
    expect(JSON.stringify(n)).not.toMatch(/Seen|Resolved|no longer needs you/);
  });
});

describe("badge pushes", () => {
  const badge = {
    type: "badge",
    tag: "pifi-summary",
    badge: 2,
    badgeRev: 7,
    title: "PiFi",
    body: "2 waiting on you",
    url: "/code",
  } as const;

  it("passes badgeRev through show and clear", () => {
    expect(
      parsePushData(json({ type: "show", title: "t", body: "b", tag: "x", url: "/", badgeRev: 4 })),
    ).toMatchObject({ badgeRev: 4 });
    expect(parsePushData(json({ type: "clear", tag: "x", badge: 0, badgeRev: 4 }))).toEqual({
      type: "clear",
      tag: "x",
      badge: 0,
      badgeRev: 4,
    });
  });

  it("parses a badge push and falls back for a malformed one", () => {
    expect(parsePushData(json(badge))).toEqual(badge);
    expect(parsePushData(json({ ...badge, badgeRev: "7" }))).toEqual(FALLBACK_PUSH);
    expect(parsePushData(json({ ...badge, url: undefined }))).toEqual(FALLBACK_PUSH);
  });

  it("applies a badge unless a newer one was written", () => {
    expect(isNewerBadge(5, undefined)).toBe(true);
    expect(isNewerBadge(null, 3)).toBe(true);
    expect(isNewerBadge(5, 4)).toBe(false);
    expect(isNewerBadge(5, 5)).toBe(true);
    expect(isNewerBadge(5, 6)).toBe(true);
  });

  it("refreshes with the summary when the tray is empty", () => {
    expect(refreshNotice(badge, [])).toEqual({
      title: "PiFi",
      options: {
        body: "2 waiting on you",
        tag: "pifi-summary",
        silent: true,
        renotify: false,
        data: { url: "/code", resolved: true },
      },
    });
  });

  it("re-shows the newest notification silently", () => {
    const n = refreshNotice(badge, [
      { title: "Old", body: "o", tag: "a", data: { url: "/a" }, timestamp: 1 },
      { title: "New", body: "n", tag: "b", data: { url: "/b" }, timestamp: 9 },
    ]);
    expect(n).toEqual({
      title: "New",
      options: {
        body: "n",
        tag: "b",
        silent: true,
        renotify: false,
        data: { url: "/b" },
        timestamp: 9,
      },
    });
  });

  it("updates the summary text when the summary is the newest", () => {
    const n = refreshNotice(badge, [
      { title: "PiFi", body: "old text", tag: "pifi-summary", data: null, timestamp: 9 },
    ]);
    expect(n.options.body).toBe("2 waiting on you");
  });
});

describe("grouped notifications", () => {
  const show = (tag: string, extra: Record<string, unknown> = {}) => ({
    type: "show" as const,
    title: `Shop \u00b7 ${tag}`,
    body: `Needs input: ${tag}`,
    tag,
    url: `/code/${tag}`,
    renotify: true,
    timestamp: Number(extra.timestamp ?? 1),
    ...extra,
  });
  const family = { group: "root", groupTitle: "Shop \u00b7 Planner" };
  /** What the tray holds after the worker showed these options. */
  const tray = (n: ReturnType<typeof groupedShow>): TrayNotice => ({
    title: n.title,
    body: n.options.body as string,
    tag: n.options.tag as string,
    data: n.options.data,
    timestamp: n.options.timestamp as number | undefined,
  });

  it("parses group and groupTitle, and ignores them when absent or not strings", () => {
    expect(
      parsePushData(json({ ...show("a"), group: "root", groupTitle: "Planner" })),
    ).toMatchObject({ group: "root", groupTitle: "Planner" });
    expect(parsePushData(json({ ...show("a"), group: 5 }))).not.toHaveProperty("group");
    expect(parsePushData(json(show("a")))).not.toHaveProperty("group");
  });

  it("shows a push without a group exactly as before", () => {
    const n = groupedShow(parsePushData(json(show("a"))) as ReturnType<typeof show>, [
      { title: "x", body: "y", tag: "other", data: { url: "/", group: "root" } },
    ]);
    expect(n).toEqual({
      title: "Shop \u00b7 a",
      options: {
        body: "Needs input: a",
        tag: "a",
        data: { url: "/code/a" },
        renotify: true,
        timestamp: 1,
      },
      close: [],
    });
  });

  it("shows the first of a family as itself, with the family in its data", () => {
    const n = groupedShow(show("a", family), []);
    expect(n.title).toBe("Shop \u00b7 a");
    expect(n.options).toMatchObject({
      tag: "a",
      body: "Needs input: a",
      renotify: true,
      data: { url: "/code/a", group: "root", groupTitle: "Shop \u00b7 Planner" },
    });
    expect(n.close).toEqual([]);
  });

  it("collapses a second and third session into one notification under the newest's tag", () => {
    const first = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const second = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(first)]);
    expect(second.title).toBe("Shop \u00b7 Planner");
    expect(second.options).toMatchObject({
      tag: "b",
      body: "2 sessions \u00b7 2 updates\nShop \u00b7 b: Needs input: b",
      renotify: true,
      timestamp: 2,
      data: { url: "/code/b", group: "root", updates: 2 },
    });
    expect(second.close).toEqual(["a"]);
    const third = groupedShow(show("c", { ...family, timestamp: 3 }), [tray(second)]);
    expect(third.options).toMatchObject({
      tag: "c",
      body: "3 sessions \u00b7 3 updates\nShop \u00b7 c: Needs input: c",
      data: { url: "/code/c" },
    });
    expect(
      (third.options.data as { members: { tag: string }[] }).members.map((m) => m.tag),
    ).toEqual(["a", "b", "c"]);
    expect(third.close).toEqual(["b"]);
  });

  it("an update to a member keeps the family together and counts the update", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    const again = groupedShow(show("a", { ...family, timestamp: 3, body: "Failed: x" }), [tray(b)]);
    expect(again.options).toMatchObject({
      tag: "a",
      body: "2 sessions \u00b7 3 updates\nShop \u00b7 a: Failed: x",
      data: { url: "/code/a", updates: 3 },
    });
    expect(again.close).toEqual(["b"]);
  });

  it("a quiet update does not alert, and other families and plain notifications are untouched", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const other = { title: "o", body: "o", tag: "o", data: { url: "/o", group: "elsewhere" } };
    const plain = { title: "p", body: "p", tag: "p", data: { url: "/p" } };
    const n = groupedShow(show("b", { ...family, timestamp: 2, renotify: false }), [
      tray(a),
      other,
      plain,
    ]);
    expect(n.options).toMatchObject({ tag: "b", renotify: false, silent: true });
    expect(n.close).toEqual(["a"]);
  });

  it("taking a session out of a collapsed notification shows the rest, a single one as itself", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    const c = groupedShow(show("c", { ...family, timestamp: 3 }), [tray(b)]);
    const r = pruneFamily(tray(c), (m) => m.tag === "c");
    expect(r).toMatchObject({
      action: "replace",
      close: ["c"],
      note: { options: { tag: "b", silent: true, renotify: false } },
    });
    const left = pruneFamily(tray(c), (m) => m.tag === "a");
    expect(left).toMatchObject({ action: "replace", close: [], note: { options: { tag: "c" } } });
    const one = pruneFamily(tray(b), (m) => m.tag === "b");
    expect(one).toMatchObject({
      action: "replace",
      note: {
        title: "Shop \u00b7 a",
        options: { tag: "a", body: "Needs input: a", data: { url: "/code/a", group: "root" } },
      },
    });
    expect(pruneFamily(tray(b), () => true)).toEqual({ action: "close", tag: "b" });
    expect(pruneFamily(tray(b), () => false)).toEqual({ action: "keep" });
    expect(pruneFamily(tray(a), () => true)).toEqual({ action: "keep" });
  });

  it("a member that no longer needs you stays in the family quietly, or is dropped with a window open", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    const open = [tray(b)];
    const settled = settleInFamily(
      "a",
      open,
      { title: "Shop \u00b7 a", body: "Last words" },
      false,
    );
    expect(settled).toMatchObject({
      action: "replace",
      close: [],
      note: { options: { tag: "b", silent: true } },
    });
    if (settled?.action !== "replace") throw new Error("expected a replacement");
    const members = (
      settled.note.options.data as { members: { tag: string; resolved?: boolean; body: string }[] }
    ).members;
    expect(members).toEqual([
      expect.objectContaining({ tag: "a", body: "Last words", resolved: true }),
      expect.objectContaining({ tag: "b" }),
    ]);
    expect(members[1]).not.toHaveProperty("resolved");
    const dropped = settleInFamily("a", open, {}, true);
    expect(dropped).toMatchObject({ action: "replace", note: { options: { tag: "b" } } });
    // Not part of a collapsed notification: the worker's own handling applies.
    expect(settleInFamily("zzz", open, {}, false)).toBeNull();
    expect(settleInFamily("a", [tray(a)], {}, false)).toBeNull();
  });

  it("a tap on a collapsed notification leaves the other members in the tray, quietly", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    const c = groupedShow(show("c", { ...family, timestamp: 3 }), [tray(b)]);
    // The tap opens c (the newest); a and b still wait on you.
    const rest = afterClick(tray(c));
    expect(rest).toMatchObject({
      title: "Shop \u00b7 Planner",
      options: { tag: "b", silent: true, renotify: false, data: { url: "/code/b" } },
    });
    expect(
      (rest!.options.data as { members: { tag: string }[] }).members.map((m) => m.tag),
    ).toEqual(["a", "b"]);
    // Two members: the one left shows as itself, still in its family.
    expect(afterClick(tray(b))).toMatchObject({
      title: "Shop \u00b7 a",
      options: { tag: "a", silent: true, data: { url: "/code/a", group: "root" } },
    });
    // A notification for one session has nothing else to keep.
    expect(afterClick(tray(a))).toBeNull();
  });

  it("a settled member never leads while another still needs you", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    // The newest member (b) settles while you are away: a still waits, so a leads.
    const settled = settleInFamily("b", [tray(b)], { body: "Done" }, false);
    expect(settled).toMatchObject({
      action: "replace",
      close: ["b"],
      note: {
        options: {
          tag: "a",
          body: "2 sessions \u00b7 2 updates\nShop \u00b7 a: Needs input: a",
          data: { url: "/code/a" },
        },
      },
    });
    if (settled?.action !== "replace") throw new Error("expected a replacement");
    expect(settled.note.options.data).not.toHaveProperty("resolved");
    // Once a settles too, the newest leads again.
    const both = settleInFamily(
      "a",
      [{ title: "t", body: "x", tag: "a", data: settled.note.options.data }],
      {},
      false,
    );
    expect(both).toMatchObject({
      close: ["a"],
      note: { options: { tag: "b", data: { url: "/code/b", resolved: true } } },
    });
  });

  it("a lone member that settled stays in its family, so the next one collapses with it", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const settled = settledNotice(
      "a",
      { title: a.title, body: a.options.body as string, data: a.options.data },
      { body: "Done" },
    );
    expect(settled.options.data).toEqual({
      url: "/code/a",
      resolved: true,
      group: "root",
      groupTitle: "Shop \u00b7 Planner",
    });
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [
      { title: settled.title, body: settled.options.body, tag: "a", data: settled.options.data },
    ]);
    expect(b.close).toEqual(["a"]);
    expect(b.options).toMatchObject({ tag: "b", data: { url: "/code/b" } });
    expect(b.options.data).not.toHaveProperty("resolved");
    expect((b.options.data as { members: unknown[] }).members).toEqual([
      expect.objectContaining({ tag: "a", body: "Done", resolved: true }),
      expect.objectContaining({ tag: "b" }),
    ]);
  });

  it("tracks a whole family of 13, and lets settled members go first past that", () => {
    expect(MAX_MEMBERS).toBe(13);
    let open: TrayNotice[] = [];
    const add = (tag: string, timestamp: number) => {
      const n = groupedShow(show(tag, { ...family, timestamp }), open);
      open = [...open.filter((t) => t.tag !== n.options.tag && !n.close.includes(t.tag)), tray(n)];
    };
    for (let i = 0; i < 13; i++) add(`s${i}`, i + 1);
    expect(open).toHaveLength(1);
    const tags = () => (open[0]!.data as { members: { tag: string }[] }).members.map((m) => m.tag);
    expect(tags()).toHaveLength(13);
    expect(open[0]!.body.startsWith("13 sessions")).toBe(true);
    // s5 settles; a 14th member pushes it out rather than s0, which still waits.
    const settled = settleInFamily("s5", open, {}, false);
    if (settled?.action !== "replace") throw new Error("expected a replacement");
    open = [tray({ title: settled.note.title, options: settled.note.options, close: [] })];
    add("s13", 14);
    expect(tags()).toHaveLength(13);
    expect(tags()).toContain("s0");
    expect(tags()).not.toContain("s5");
  });

  it("a push without a group for a collapsed member takes only that member out", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    // b left the family (its root's children were closed): it no longer carries a group.
    const plain = groupedShow(show("b", { timestamp: 3, renotify: false }), [tray(b)]);
    expect(plain.options).toMatchObject({ tag: "b", data: { url: "/code/b" } });
    expect(plain.close).toEqual([]);
    // a is shown again as itself first; the collapsed notification (tag b) goes before b is shown.
    expect(plain.leave).toMatchObject({
      action: "replace",
      close: ["b"],
      note: {
        title: "Shop \u00b7 a",
        options: { tag: "a", silent: true, data: { group: "root" } },
      },
    });
    // Another family's member joining this one leaves its old family the same way.
    const c = groupedShow(show("c", { ...family, timestamp: 3 }), [tray(b)]);
    const moved = groupedShow(show("c", { group: "other", timestamp: 4 }), [tray(c)]);
    expect(moved.leave?.note.options.tag).toBe("b");
    expect(moved.options).toMatchObject({ tag: "c", data: { group: "other" } });
    // A member of its own family is merged as before, with nothing to leave.
    expect(groupedShow(show("a", { ...family, timestamp: 5 }), [tray(b)])).not.toHaveProperty(
      "leave",
    );
  });

  it("once every member is settled the collapsed notification is flagged resolved", () => {
    const a = groupedShow(show("a", { ...family, timestamp: 1 }), []);
    const b = groupedShow(show("b", { ...family, timestamp: 2 }), [tray(a)]);
    const once = settleInFamily("a", [tray(b)], {}, false);
    if (once?.action !== "replace") throw new Error("expected a replacement");
    expect(once.note.options.data).not.toHaveProperty("resolved");
    const twice = pruneFamily(
      { title: "t", body: "b", tag: "b", data: once.note.options.data },
      (m) => m.tag === "zzz",
    );
    expect(twice).toEqual({ action: "keep" });
    const both = settleInFamily(
      "b",
      [{ title: "t", body: "b", tag: "b", data: once.note.options.data }],
      {},
      false,
    );
    if (both?.action !== "replace") throw new Error("expected a replacement");
    expect(both.note.options.data).toMatchObject({ resolved: true });
  });
});

describe("serialQueue", () => {
  const family = { group: "root", groupTitle: "Shop \u00b7 Planner" };
  const show = (tag: string, timestamp: number) => ({
    type: "show" as const,
    title: `Shop \u00b7 ${tag}`,
    body: `Needs input: ${tag}`,
    tag,
    url: `/code/${tag}`,
    renotify: true,
    timestamp,
    ...family,
  });
  /** The worker's push handling against a tray that answers asynchronously, like the real one. */
  function worker(run: <T>(task: () => Promise<T>) => Promise<T>) {
    let tray: TrayNotice[] = [];
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const handle = (p: ReturnType<typeof show>) =>
      run(async () => {
        await tick();
        const n = groupedShow(p, tray);
        await tick();
        tray = tray.filter((t) => t.tag !== n.options.tag);
        tray.push({
          title: n.title,
          body: n.options.body as string,
          tag: n.options.tag as string,
          data: n.options.data,
          timestamp: n.options.timestamp as number | undefined,
        });
        tray = tray.filter((t) => !n.close.includes(t.tag));
      });
    return { handle, tray: () => tray };
  }

  it("family pushes that arrive together merge into one notification", async () => {
    const w = worker(serialQueue());
    await w.handle(show("a", 1));
    await Promise.all([w.handle(show("b", 2)), w.handle(show("c", 3))]);
    expect(w.tray()).toHaveLength(1);
    expect((w.tray()[0]!.data as { members: { tag: string }[] }).members.map((m) => m.tag)).toEqual(
      ["a", "b", "c"],
    );
    // Without the queue both read the same tray and the family splits.
    const racing = worker((task) => task());
    await racing.handle(show("a", 1));
    await Promise.all([racing.handle(show("b", 2)), racing.handle(show("c", 3))]);
    expect(racing.tray()).toHaveLength(2);
  });

  it("runs tasks in order and keeps going after one fails", async () => {
    const run = serialQueue();
    const order: string[] = [];
    const first = run(async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push("first");
      throw new Error("boom");
    });
    const second = run(async () => {
      order.push("second");
      return 2;
    });
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(["first", "second"]);
  });
});

describe("notification links", () => {
  const exact = "/code/ses_a?interaction=int_1";

  it("keeps a relative app path with its query and sends anything else to Activity", () => {
    expect(appPath(exact)).toBe(exact);
    expect(appPath("/tasks/t1")).toBe("/tasks/t1");
    for (const bad of [
      "https://evil.example/x",
      "//evil.example/x",
      "/\\evil.example/x",
      "/\t/evil.example",
      "/.//evil.example",
      "javascript:alert(1)",
      "code/ses_a",
      "/api/logout",
      "",
      7,
      undefined,
    ]) {
      expect(appPath(bad)).toBe("/attention");
    }
    const shown = parsePushData(
      json({ type: "show", title: "t", body: "b", tag: "x", url: "https://evil.example/" }),
    );
    expect(shown).toMatchObject({ type: "show", url: "/attention" });
    expect(parsePushData(json({ type: "clear", tag: "x", url: "//evil.example" }))).toEqual({
      type: "clear",
      tag: "x",
    });
  });

  it("a settled notification still names the request it was about, not the next one", () => {
    const prev = { title: "t", body: "b", data: { url: exact } };
    const next = { url: "/code/ses_a" };
    expect(settledNotice("session-ses_a", prev, next).options.data.url).toBe(exact);
    expect(settledNotice("session-ses_a", prev, { url: "/code/ses_b" }).options.data.url).toBe(
      "/code/ses_b",
    );
    expect(settledNotice("session-ses_a", null, next).options.data.url).toBe("/code/ses_a");
  });
});
