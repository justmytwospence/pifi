import { join } from "node:path";
import type { Client } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { forgetStaleClients } from "../src/client-retention.js";
import { EventHub, migrate, openDb, Store } from "../src/index.js";
import { tempDir } from "./helpers.js";

let db: ReturnType<typeof openDb> | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const NOW = Date.parse("2026-12-17T00:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function makeStore(): Store {
  db = openDb(join(tempDir("pifi-client-retention-"), "db.sqlite"));
  migrate(db);
  return new Store(db, new EventHub(), () => new Date(NOW));
}

function client(name: string, over: Partial<Client> = {}): Client {
  return {
    id: `herdr:${name}@mac`,
    kind: "herdr",
    name,
    machine: "mac",
    deviceId: "dev_1",
    hostId: null,
    mirror: "all",
    scopeId: null,
    bindingSetAt: null,
    shows: [],
    lastSeenAt: ago(1),
    createdAt: ago(100),
    ...over,
  };
}

describe("forgetting clients", () => {
  it("forgets clients unseen for 30 days, with their binding", () => {
    const store = makeStore();
    store.putClient(client("live"));
    store.putClient(client("gone", { lastSeenAt: ago(31) }));
    store.putClient(client("edge", { lastSeenAt: ago(29.9) }));
    // Bound before its daemon ever reported: counts from the binding.
    store.putClient(
      client("bound", {
        lastSeenAt: new Date(0).toISOString(),
        createdAt: ago(40),
        bindingSetAt: ago(2),
      }),
    );
    store.putClient(client("never", { lastSeenAt: new Date(0).toISOString(), createdAt: ago(45) }));
    expect(forgetStaleClients(store).sort()).toEqual(["herdr:gone@mac", "herdr:never@mac"]);
    expect(
      store.clients
        .list()
        .map((c) => c.name)
        .sort(),
    ).toEqual(["bound", "edge", "live"]);
    expect(forgetStaleClients(store)).toEqual([]);
  });
});
