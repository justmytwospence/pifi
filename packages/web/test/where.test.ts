import { describe, expect, it } from "vitest";
import {
  clientLabel,
  clientName,
  effectiveWhere,
  liveHostIds,
  runLocationOptions,
  sameWhere,
  sessionIsWhere,
  sessionWhereToken,
  shownIn,
  whereLabel,
} from "../src/features/scopes/where";
import { session } from "./fixtures";

const viewer = (clientId: string | null, machine: string | null, auto = false) => ({
  id: "v",
  clientId,
  paneId: null,
  machine,
  auto,
  leader: false,
  passive: false,
});

describe("where", () => {
  it("labels clients through the host's PiFi name, and hosts", () => {
    expect(clientName("herdr:default@mac-pro")).toBe("herdr default");
    expect(clientLabel("herdr:default@mac-pro")).toBe("herdr default on mac-pro");
    expect(clientLabel("herdr:default@mac-pro", "Mac")).toBe("herdr default on Mac");
    expect(clientLabel("odd")).toBe("odd");
    const hosts = { h1: { name: "NUC" }, h2: { name: "Mac" } };
    expect(whereLabel({ kind: "host", id: "h1" }, hosts)).toBe("NUC");
    expect(whereLabel({ kind: "host", id: "h9" }, {})).toBe("Unknown host");
    expect(whereLabel({ kind: "client", id: "herdr:a@mac-pro", hostId: "h2" }, hosts)).toBe(
      "herdr a on Mac",
    );
    expect(whereLabel({ kind: "client", id: "herdr:a@mac-pro" }, hosts)).toBe("herdr a on mac-pro");
  });

  it("matches by client or host", () => {
    const s = {
      hostId: "h1",
      runtime: "idle" as const,
      connectivity: "connected" as const,
      viewers: [viewer("herdr:a@m", "m")],
    };
    expect(sessionIsWhere(null, s)).toBe(true);
    expect(sessionIsWhere({ kind: "client", id: "herdr:a@m" }, s)).toBe(true);
    expect(sessionIsWhere({ kind: "client", id: "herdr:b@m" }, s)).toBe(false);
    expect(sessionIsWhere({ kind: "host", id: "h1" }, s)).toBe(true);
    expect(sessionIsWhere({ kind: "host", id: "h2" }, s)).toBe(false);
    expect(sessionIsWhere({ kind: "client", id: "herdr:a@m" }, { ...s, viewers: [] })).toBe(false);
    expect(sessionIsWhere({ kind: "client", id: "herdr:a@m" }, { ...s, runtime: "stopped" })).toBe(
      false,
    );
    // An older row's hand-run place is not where the session is.
    const old = { ...s, viewers: [], external: { client: "herdr:a@m" } };
    expect(sessionIsWhere({ kind: "client", id: "herdr:a@m" }, old)).toBe(false);
  });

  it("offers distinct current clients only on non-revoked known hosts", () => {
    const hosts = {
      h1: { name: "Zulu" },
      h2: { name: "Alpha" },
      old: { name: "Old", revokedAt: "x" },
    };
    const make = (id: string, hostId: string, clientId: string | null, extra = {}) =>
      session(id, {
        hostId,
        connectivity: "connected",
        viewers: [viewer(clientId, clientId?.split("@")[1] ?? "zulu")],
        ...extra,
      });
    const sessions = {
      a: make("a", "h1", "herdr:a@zulu"),
      duplicate: make("duplicate", "h1", "herdr:a@zulu"),
      b: make("b", "h2", "tmux:b@alpha"),
      old: make("old", "old", "herdr:old@zulu"),
      unknown: make("unknown", "missing", "herdr:unknown@zulu"),
      stopped: make("stopped", "h1", "herdr:stale@zulu", { runtime: "stopped" }),
      archived: make("archived", "h1", "herdr:archived@zulu", { archivedAt: "2025-01-01" }),
      // An older row's hand-run place is no client to filter by.
      remembered: make("remembered", "h1", null, {
        place: { terminalId: "herdr:remembered@zulu", pane: null },
        external: { client: "herdr:remembered@zulu" },
      }),
    };
    expect(runLocationOptions(hosts, sessions)).toEqual({
      hosts: [
        { where: { kind: "host", id: "h2" }, label: "Alpha" },
        { where: { kind: "host", id: "h1" }, label: "Zulu" },
      ],
      clients: [
        { where: { kind: "client", id: "herdr:a@zulu", hostId: "h1" }, label: "herdr a on Zulu" },
        { where: { kind: "client", id: "tmux:b@alpha", hostId: "h2" }, label: "tmux b on Alpha" },
      ],
    });
    expect(runLocationOptions({}, sessions)).toEqual({ hosts: [], clients: [] });
  });

  it("never filters by a revoked host", () => {
    const hosts = { h1: { name: "NUC", revokedAt: null }, h2: { name: "Old", revokedAt: "x" } };
    expect(liveHostIds(hosts)).toEqual(["h1"]);
    expect(effectiveWhere({ kind: "host", id: "h2" }, hosts)).toBeNull();
    expect(effectiveWhere({ kind: "client", id: "t", hostId: "h2" }, hosts)).toBeNull();
    expect(effectiveWhere({ kind: "host", id: "h1" }, hosts)).toEqual({ kind: "host", id: "h1" });
    expect(effectiveWhere(null, hosts)).toBeNull();
  });

  it("a stored terminal Where reads as a client", () => {
    const hosts = { h1: { name: "NUC", revokedAt: null } };
    const stored = { kind: "terminal", id: "herdr:a@m", hostId: "h1" } as never;
    expect(effectiveWhere(stored, hosts)).toEqual({
      kind: "client",
      id: "herdr:a@m",
      hostId: "h1",
    });
  });

  it("compares places by kind, id and client host", () => {
    expect(sameWhere({ kind: "host", id: "a" }, { kind: "host", id: "a" })).toBe(true);
    expect(sameWhere({ kind: "client", id: "a", hostId: "h" }, { kind: "client", id: "a" })).toBe(
      false,
    );
    expect(
      sameWhere(
        { kind: "client", id: "a", hostId: "h" },
        { kind: "client", id: "a", hostId: "other" },
      ),
    ).toBe(false);
    expect(sameWhere({ kind: "host", id: "a" }, { kind: "client", id: "a" })).toBe(false);
    expect(sameWhere(null, { kind: "host", id: "a" })).toBe(false);
  });

  it("gives a row the host when there are several and no client views it", () => {
    const held = { hostId: "h1", runtime: "idle" } as const;
    expect(sessionWhereToken(held, "Mac", false)).toBeNull();
    // An older row's enrolment names no terminal.
    expect(
      sessionWhereToken({ ...held, external: { client: "herdr:default@mac-pro" } }, "Mac", false),
    ).toBeNull();
    expect(sessionWhereToken(held, "Mac", true)).toEqual({ kind: "host", label: "Mac" });
  });

  it("lists where a session is open, without duplicates", () => {
    const v = (clientId: string | null, machine: string | null) => ({
      id: "v",
      clientId,
      paneId: null,
      machine,
      auto: false,
      leader: false,
      passive: false,
    });
    const hosts = { h1: { name: "Mac" } };
    const c = "connected" as const;
    expect(shownIn({ connectivity: c }, hosts)).toEqual([]);
    expect(shownIn({ connectivity: "unreachable", viewers: [v(null, "mac-pro")] }, hosts)).toEqual(
      [],
    );
    expect(
      shownIn(
        {
          connectivity: c,
          viewers: [
            v(null, "mac-pro"),
            v(null, "mac-pro"),
            v("herdr:default@mac-pro", "mac-pro"),
            v(null, null),
          ],
        },
        hosts,
      ),
    ).toEqual(["A terminal on mac-pro", "herdr default on mac-pro"]);
    expect(shownIn({ connectivity: c, viewers: [v("tmux:main@x", "mac")] }, hosts)).toEqual([
      "tmux main on Mac",
    ]);
  });

  it("a session viewed in a client is found by that client", () => {
    const hosts = { h1: { name: "NUC" }, h2: { name: "mac-pro" } };
    const viewed = session("viewed", {
      hostId: "h1",
      connectivity: "connected",
      viewers: [viewer("herdr:default@mac-pro", "mac-pro"), viewer(null, "mac-pro")],
    });
    const where = { kind: "client", id: "herdr:default@mac-pro", hostId: "h2" } as const;
    expect(runLocationOptions(hosts, { viewed }).clients).toEqual([
      { where, label: "herdr default on mac-pro" },
    ]);
    expect(sessionIsWhere(where, viewed)).toBe(true);
    expect(sessionIsWhere({ kind: "client", id: "herdr:default@mac-pro" }, viewed)).toBe(true);
    expect(sessionIsWhere({ kind: "client", id: "tmux:main@mac-pro" }, viewed)).toBe(false);
    expect(sessionIsWhere(where, { ...viewed, runtime: "stopped" })).toBe(false);
    expect(sessionIsWhere(where, { ...viewed, connectivity: "unreachable" })).toBe(false);
    expect(sessionWhereToken(viewed, "NUC", true, hosts)).toEqual({
      kind: "terminal",
      label: "herdr default on mac-pro",
    });
    // A view a person opened names the row before a mirror's.
    const both = {
      ...viewed,
      viewers: [
        viewer("tmux:mirror@mac-pro", "mac-pro", true),
        viewer("herdr:a@mac-pro", "mac-pro"),
      ],
    };
    expect(sessionWhereToken(both, "NUC", false, hosts)?.label).toBe("herdr a on mac-pro");
  });
});
