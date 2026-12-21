// @vitest-environment happy-dom
import type { HostFeed } from "@pifi/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  calls: 0,
  next: [] as ((v: unknown) => void)[],
  fail: false,
}));
vi.mock("../src/sync/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/api")>()),
  apiGet: (_path: string, _q: unknown, signal?: AbortSignal) => {
    api.calls++;
    return new Promise((resolve, reject) => {
      if (api.fail) reject(new Error("down"));
      api.next.push(resolve);
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  },
}));

const { useSyncStore } = await import("../src/sync/store");
const { resetFeeds, useFeedsStore, useSessionFeeds, poll } = await import(
  "../src/features/feeds/store"
);
const { feedAttention, feedCounts, feedSections, findFeedRow, inFilter } = await import(
  "../src/features/feeds/model"
);
const { FeedSections } = await import("../src/features/feeds/FeedRows");

const feed = (over: Partial<HostFeed> = {}): HostFeed => ({
  hostId: "hst_mac",
  sourceId: "roam",
  label: "Pi Roam",
  origin: null,
  arrivalPrefix: "/at/w/",
  generatedAt: 1,
  partial: false,
  rows: [
    { id: "w1", title: "<b>Garden</b>", status: "idle", touchedAt: 2, waiting: 1 },
    { id: "w2", title: "Reading", status: "working", touchedAt: 3, waiting: 0 },
    { id: "w3", title: "Old", status: "stopped", touchedAt: 1, waiting: null },
    { id: "w4", title: "Broken", status: "failed", touchedAt: 4, waiting: 0 },
  ],
  ...over,
});
const hosts = { hst_mac: { id: "hst_mac", name: "mac" } } as never;
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function Probe() {
  const feeds = useSessionFeeds();
  return <p data-testid="n">{feeds.length}</p>;
}

beforeEach(() => {
  resetFeeds();
  api.calls = 0;
  api.next = [];
  api.fail = false;
  useSyncStore.setState({
    hydrated: true,
    connection: { state: "live", attempts: 0 },
    serverApiLevel: 28,
  });
});
afterEach(() => {
  cleanup();
  resetFeeds();
});

describe("the feeds poll", () => {
  it("is one shared read while anything shows them, and stops with the last", async () => {
    const a = render(<Probe />);
    const b = render(<Probe />);
    await flush();
    expect(api.calls).toBe(1);
    await act(async () => api.next[0]!({ feeds: [feed()] }));
    await flush();
    expect(screen.getAllByTestId("n")[0]!.textContent).toBe("1");
    a.unmount();
    b.unmount();
    expect(useFeedsStore.getState().feeds).toHaveLength(1);
  });

  it("never asks an older coordinator, a lost connection or a signed-out page", async () => {
    useSyncStore.setState({ serverApiLevel: 27 });
    render(<Probe />);
    await flush();
    expect(api.calls).toBe(0);
    useSyncStore.setState({
      serverApiLevel: 28,
      connection: { state: "reconnecting", attempts: 1 },
    });
    await flush();
    expect(api.calls).toBe(0);
    useSyncStore.setState({ connection: { state: "live", attempts: 0 } });
    await flush();
    expect(api.calls).toBe(1);
    // Sign-out: a reply from before is dropped and nothing stays.
    useSyncStore.getState().reset();
    await act(async () => api.next[0]!({ feeds: [feed()] }));
    await flush();
    expect(useFeedsStore.getState().feeds).toEqual([]);
  });

  it("a failure keeps PiFi online and the rows until they age out", async () => {
    useFeedsStore.setState({ feeds: [feed()], fetchedAt: Date.now() });
    api.fail = true;
    await poll();
    expect(useSyncStore.getState().connection.state).toBe("live");
    expect(useFeedsStore.getState().feeds).toHaveLength(1);
    useFeedsStore.setState({ fetchedAt: Date.now() - 60_000 });
    await poll();
    expect(useFeedsStore.getState().feeds).toEqual([]);
  });
});

describe("feed rows", () => {
  const f = { query: "", where: null, scoped: false };

  it("filter like PiFi's own: waiting and failures need you, busy never does", () => {
    const sections = (filter: "current" | "active" | "attention" | "archived") =>
      feedSections([feed()], hosts, { ...f, filter }).flatMap((s) => s.rows.map((r) => r.id));
    expect(sections("current")).toEqual(["w4", "w1", "w2", "w3"]);
    expect(sections("active")).toEqual(["w4", "w1", "w2"]);
    expect(sections("attention")).toEqual(["w4", "w1"]);
    expect(sections("archived")).toEqual([]);
    expect(feedCounts([feed()], hosts, f)).toEqual({
      current: 4,
      active: 3,
      attention: 2,
      archived: 0,
    });
    expect(feedAttention([feed()], hosts).map((r) => r.id)).toEqual(["w4", "w1"]);
    expect(inFilter({ status: "working", waiting: 0 } as never, "attention")).toBe(false);
  });

  it("follow search, host and scope filters; a terminal filter hides them", () => {
    const ids = (over: Partial<typeof f>) =>
      feedSections([feed()], hosts, { ...f, ...over, filter: "current" }).flatMap((s) =>
        s.rows.map((r) => r.id),
      );
    expect(ids({ query: "read" })).toEqual(["w2"]);
    expect(ids({ query: "pi roam" })).toHaveLength(4);
    expect(ids({ where: { kind: "host", id: "hst_other" } })).toEqual([]);
    expect(ids({ where: { kind: "client", id: "herdr:x" } })).toEqual([]);
    expect(ids({ scoped: true })).toEqual([]);
  });

  it("keep sources and hosts apart, even with equal ids", () => {
    const two = [feed(), feed({ hostId: "hst_nuc", rows: [feed().rows[0]!] })];
    const rows = feedSections(two, hosts, { ...f, filter: "current" });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.flatMap((s) => s.rows.map((r) => r.key))).size).toBe(5);
    expect(findFeedRow(two, hosts, "hst_nuc", "roam", "w1")?.hostName).toBe("a host");
    expect(findFeedRow(two, hosts, "hst_mac", "other", "w1")).toBeNull();
  });

  it("draw as read-only links to PiFi's page, titles as text, a partial list said", () => {
    render(
      <MemoryRouter>
        <FeedSections
          sections={feedSections([feed({ partial: true })], hosts, { ...f, filter: "current" })}
        />
      </MemoryRouter>,
    );
    const links = screen.getAllByTestId("feed-row");
    expect(links[0]!.getAttribute("href")).toBe("/code/external/hst_mac/roam/w4");
    expect(screen.getByText("<b>Garden</b>")).toBeTruthy();
    expect(screen.getByTestId("feed-partial").textContent).toBe("Showing a partial list.");
    expect(screen.getByText(/requests unknown/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
