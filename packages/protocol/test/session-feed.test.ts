import { describe, expect, it } from "vitest";
import {
  canonicalOrigin,
  HostSessionFeed,
  HostToCoordinator,
  SESSION_FEED_MAX_ROWS,
  SessionFeed,
  SessionFeedPrefix,
  sessionFeedPath,
  sessionFeedUrl,
} from "../src/index.js";

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Session ${id}`,
  status: "idle",
  touchedAt: 1,
  waiting: 0,
  ...over,
});
const feed = (over: Record<string, unknown> = {}) => ({
  v: 1,
  sourceId: "roam",
  label: "Pi Roam",
  generatedAt: 10,
  partial: false,
  rows: [row("ws_1")],
  ...over,
});

describe("session feed snapshots", () => {
  it("accept the provider's shape", () => {
    expect(SessionFeed.parse(feed())).toEqual(feed());
    expect(SessionFeed.safeParse(feed({ rows: [row("a", { waiting: null })] })).success).toBe(true);
  });

  it("refuse malformed ids, titles, times and counts", () => {
    for (const bad of [
      row(".."),
      row("a/b"),
      row(""),
      row("a", { title: "two\nlines" }),
      row("a", { title: "  " }),
      row("a", { touchedAt: -1 }),
      row("a", { touchedAt: 1.5 }),
      row("a", { waiting: 1001 }),
      row("a", { status: "waiting" }),
    ])
      expect(SessionFeed.safeParse(feed({ rows: [bad] })).success, JSON.stringify(bad)).toBe(false);
  });

  it("refuse duplicate rows, too many rows, too many bytes and undeclared fields", () => {
    expect(SessionFeed.safeParse(feed({ rows: [row("a"), row("a")] })).success).toBe(false);
    const many = Array.from({ length: SESSION_FEED_MAX_ROWS + 1 }, (_, i) => row(`s${i}`));
    expect(SessionFeed.safeParse(feed({ rows: many })).success).toBe(false);
    const heavy = Array.from({ length: SESSION_FEED_MAX_ROWS }, (_, i) =>
      row(`s${i}`, { title: "x".repeat(160) }),
    );
    expect(SessionFeed.safeParse(feed({ rows: heavy })).success).toBe(true);
    expect(SessionFeed.safeParse(feed({ rows: [row("a", { prompt: "secret" })] })).success).toBe(
      false,
    );
    expect(SessionFeed.safeParse(feed({ token: "x" })).success).toBe(false);
    expect(SessionFeed.safeParse(feed({ sourceId: "Roam!" })).success).toBe(false);
  });
});

describe("where a session opens", () => {
  it("only on a canonical https origin, never a loopback one", () => {
    expect(canonicalOrigin("https://pi.example.com")).toBe("https://pi.example.com");
    for (const bad of [
      "http://pi.example.com",
      "https://pi.example.com/",
      "https://pi.example.com/x",
      "https://u:p@pi.example.com",
      "https://pi.example.com?x=1",
      "https://pi.example.com#t",
      "https://localhost:8799",
      "https://127.0.0.1",
      "https://[::1]",
      "//pi.example.com",
      "https://pi.example.com\\x",
      "https://pi%2eexample.com",
      "javascript:alert(1)",
    ])
      expect(canonicalOrigin(bad), bad).toBeNull();
  });

  it("with a safe absolute prefix", () => {
    expect(SessionFeedPrefix.safeParse("/at/w/").success).toBe(true);
    expect(SessionFeedPrefix.safeParse("/").success).toBe(true);
    for (const bad of ["at/w/", "/at/w", "/../w/", "/a//", "//evil/", "/a\\b/", "/%2f/"])
      expect(SessionFeedPrefix.safeParse(bad).success, bad).toBe(false);
  });

  it("links into the runtime with an encoded id, and keeps PiFi's own path shareable", () => {
    const f = { origin: "https://pi.example.com", arrivalPrefix: "/at/w/" };
    expect(sessionFeedUrl(f, "ws_1")).toBe("https://pi.example.com/at/w/ws_1");
    expect(sessionFeedUrl({ ...f, origin: null }, "ws_1")).toBeNull();
    expect(sessionFeedPath("hst 1", "roam", "ws_1")).toBe("/code/external/hst%201/roam/ws_1");
  });
});

describe("the host frame", () => {
  it("carries one source or a clear, never a host id", () => {
    const host = {
      sourceId: "roam",
      label: "Pi Roam",
      origin: null,
      arrivalPrefix: "/at/w/",
      generatedAt: 1,
      partial: false,
      rows: [row("ws_1")],
    };
    expect(HostToCoordinator.safeParse({ type: "sessionFeed", feed: host }).success).toBe(true);
    expect(HostToCoordinator.safeParse({ type: "sessionFeed", feed: null }).success).toBe(true);
    expect(HostSessionFeed.safeParse({ ...host, hostId: "hst_x" }).success).toBe(false);
  });
});
