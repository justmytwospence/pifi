// @module-tag slow
import { PROVIDER_SIGN_IN_FEATURE } from "@pifi/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enrollHost, FakeHost, startCoordinator, type TestCoordinator } from "./helpers.js";

let t: TestCoordinator;
let host: FakeHost;
let hostId: string;

const flow = (over: Record<string, unknown> = {}) => ({
  flowId: "flow1",
  providerId: "anthropic",
  providerName: "Anthropic",
  method: "oauth",
  state: "waiting",
  steps: [],
  prompt: null,
  message: null,
  ...over,
});

beforeEach(async () => {
  t = await startCoordinator({ schedulerTickMs: 0, dispatcher: { tickMs: 0 } });
  const creds = await enrollHost(t);
  hostId = creds.hostId;
  host = new FakeHost(t.c.localUrl.replace("http", "ws"), creds.hostId, creds.credential);
});

afterEach(async () => {
  await host?.close();
  await t?.cleanup();
});

describe("provider sign-in routes", () => {
  it("relays each step to a host that supports it and returns no secrets", async () => {
    host.handler = (command) => {
      if (command.type === "host.providers") {
        return {
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              oauth: true,
              apiKey: true,
              configured: false,
              source: null,
            },
          ],
        };
      }
      if (command.type === "host.providerSignIn") return flow();
      return null;
    };
    await host.open({ features: [PROVIDER_SIGN_IN_FEATURE] });
    const list = await t.admin("GET", `/api/hosts/${hostId}/providers`);
    expect(list.body.providers[0]).toMatchObject({ id: "anthropic", configured: false });

    const start = await t.admin("POST", `/api/hosts/${hostId}/provider-signin`, {
      providerId: "anthropic",
      method: "oauth",
    });
    expect(start.status).toBe(200);
    const answer = await t.admin("POST", `/api/hosts/${hostId}/provider-signin/flow1`, {
      promptId: "p1",
      value: "code#state",
    });
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).not.toContain("code#state");
    expect((await t.admin("GET", `/api/hosts/${hostId}/provider-signin/flow1`)).status).toBe(200);
    expect((await t.admin("DELETE", `/api/hosts/${hostId}/provider-signin/flow1`)).status).toBe(
      200,
    );

    const sent = host.commands
      .map((c) => c.command)
      .filter((c) => c.type === "host.providerSignIn");
    expect(sent).toMatchObject([
      { op: "start", providerId: "anthropic", method: "oauth" },
      { op: "answer", flowId: "flow1", promptId: "p1", value: "code#state" },
      { op: "status", flowId: "flow1" },
      { op: "cancel", flowId: "flow1" },
    ]);
  });

  it("rejects a bad flow id and a malformed start", async () => {
    await host.open({ features: [PROVIDER_SIGN_IN_FEATURE] });
    expect((await t.admin("GET", `/api/hosts/${hostId}/provider-signin/bad.id`)).status).toBe(400);
    expect(
      (await t.admin("POST", `/api/hosts/${hostId}/provider-signin`, { providerId: "x" })).status,
    ).toBe(400);
  });

  it("says so when the host is too old", async () => {
    await host.open({ features: [] });
    const res = await t.admin("GET", `/api/hosts/${hostId}/providers`);
    expect(res.body.error.code).toBe("unsupported_capability");
  });

  it("refuses a revoked host", async () => {
    await host.open({ features: [PROVIDER_SIGN_IN_FEATURE] });
    await t.admin("POST", `/api/hosts/${hostId}/revoke`);
    const res = await t.admin("GET", `/api/hosts/${hostId}/providers`);
    expect(res.body.error.code).toBe("forbidden");
  });
});
