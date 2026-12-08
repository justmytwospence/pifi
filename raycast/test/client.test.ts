import assert from "node:assert/strict";
import { test } from "node:test";
import { getHealth, listSessions } from "../src/lib/api.ts";
import {
  buildQuery,
  describeError,
  isAuthError,
  normalizeCoordinatorUrl,
  PifiApiError,
  PifiClient,
} from "../src/lib/client.ts";
import { json, mockServer } from "./helpers.ts";

test("sends the device credential as a bearer token and accepts JSON", async () => {
  const server = await mockServer((_req, res) => json(res, 200, { ok: true }));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "cred-123" });
    await client.get("/api/me");
    assert.equal(server.requests[0]!.headers.authorization, "Bearer cred-123");
    assert.equal(server.requests[0]!.headers.accept, "application/json");
  } finally {
    await server.close();
  }
});

test("omits Authorization without a credential (unauthenticated routes)", async () => {
  const server = await mockServer((_req, res) => json(res, 200, { ok: true }));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url });
    assert.equal(client.hasCredential, false);
    assert.equal(await getHealth(client), true);
    assert.equal(server.requests[0]!.headers.authorization, undefined);
    assert.equal(server.requests[0]!.url, "/healthz");
  } finally {
    await server.close();
  }
});

test("POST without a body still sends a JSON object", async () => {
  const server = await mockServer((_req, res) => json(res, 200, {}));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await client.post("/api/sessions/ses_1/resume");
    const req = server.requests[0]!;
    assert.equal(req.method, "POST");
    assert.equal(req.headers["content-type"], "application/json");
    assert.equal(req.body, "{}");
  } finally {
    await server.close();
  }
});

test("GET and DELETE send no body", async () => {
  const server = await mockServer((_req, res) => json(res, 200, {}));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await client.get("/api/x");
    await client.delete("/api/x");
    for (const r of server.requests) {
      assert.equal(r.body, "");
      assert.equal(r.headers["content-type"], undefined);
    }
  } finally {
    await server.close();
  }
});

test("parses the error envelope into PifiApiError", async () => {
  const server = await mockServer((_req, res) =>
    json(res, 409, {
      error: { code: "invalid_transition", message: "Only Backlog tasks can be deleted", details: { a: 1 } },
    }),
  );
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await assert.rejects(client.delete("/api/tasks/t1"), (err: unknown) => {
      assert.ok(err instanceof PifiApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "invalid_transition");
      assert.equal(err.kind, "api");
      assert.equal(err.message, "Only Backlog tasks can be deleted");
      assert.deepEqual(err.details, { a: 1 });
      return true;
    });
  } finally {
    await server.close();
  }
});

test("401 is an auth error, whatever the body", async () => {
  const server = await mockServer((_req, res) => {
    res.writeHead(401, { "content-type": "text/html" });
    res.end("<html>nope</html>");
  });
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "bad" });
    await assert.rejects(client.get("/api/me"), (err: unknown) => {
      assert.ok(isAuthError(err));
      assert.equal((err as PifiApiError).status, 401);
      assert.equal((err as PifiApiError).code, "http_401");
      assert.match(describeError(err), /Sign in again/);
      return true;
    });
  } finally {
    await server.close();
  }
});

test("401 with an envelope keeps the coordinator's code", async () => {
  const server = await mockServer((_req, res) =>
    json(res, 401, { error: { code: "device_revoked", message: "Device revoked" } }),
  );
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await assert.rejects(
      client.get("/api/me"),
      (err: unknown) => isAuthError(err) && (err as PifiApiError).code === "device_revoked",
    );
  } finally {
    await server.close();
  }
});

test("maps 403, 404 and 429 to kinds", async () => {
  const kinds: Record<number, string> = { 403: "forbidden", 404: "not_found", 429: "rate_limited", 500: "api" };
  for (const [status, kind] of Object.entries(kinds)) {
    const server = await mockServer((_req, res) => json(res, Number(status), { error: { code: "x", message: "m" } }));
    try {
      const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
      await assert.rejects(client.get("/api/x"), (err: unknown) => (err as PifiApiError).kind === kind);
    } finally {
      await server.close();
    }
  }
});

test("invalid_request details are shown in the message", () => {
  const err = new PifiApiError(400, "invalid_request", "Invalid request body", "api", {
    issues: [{ path: "title", message: "Too long" }],
  });
  assert.equal(describeError(err), "Invalid request body (title: Too long)");
});

test("a 200 that is not JSON is an invalid_response", async () => {
  const server = await mockServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>login</html>");
  });
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await assert.rejects(client.get("/api/me"), (err: unknown) => (err as PifiApiError).kind === "invalid_response");
  } finally {
    await server.close();
  }
});

test("network failures are reported as unreachable", async () => {
  const server = await mockServer((_req, res) => json(res, 200, {}));
  const url = server.url;
  await server.close();
  const client = new PifiClient({ coordinatorUrl: url, credential: "c" });
  await assert.rejects(client.get("/api/me"), (err: unknown) => {
    assert.ok(err instanceof PifiApiError);
    assert.equal(err.kind, "unreachable");
    assert.equal(err.status, 0);
    assert.match(err.message, /Cannot reach/);
    return true;
  });
});

test("a slow coordinator times out as unreachable", async () => {
  const server = await mockServer(() => {
    /* never answers */
  });
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c", timeoutMs: 50 });
    await assert.rejects(
      client.get("/api/me"),
      (err: unknown) => (err as PifiApiError).kind === "unreachable" && /timed out/.test((err as Error).message),
    );
  } finally {
    await server.close();
  }
});

test("a caller abort propagates as an abort, not as unreachable", async () => {
  const server = await mockServer(() => {
    /* never answers */
  });
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    const ctrl = new AbortController();
    const p = client.get("/api/me", undefined, ctrl.signal);
    setTimeout(() => ctrl.abort(), 20);
    await assert.rejects(p, (err: unknown) => !(err instanceof PifiApiError));
  } finally {
    await server.close();
  }
});

test("listSessions asks for top-level sessions with the literal topLevel=true", async () => {
  const server = await mockServer((_req, res) => json(res, 200, []));
  try {
    const client = new PifiClient({ coordinatorUrl: server.url, credential: "c" });
    await listSessions(client);
    await listSessions(client, { archived: "only", limit: 50 });
    const u1 = new URL(server.requests[0]!.url, "http://x");
    assert.equal(u1.pathname, "/api/sessions");
    assert.equal(u1.searchParams.get("topLevel"), "true");
    assert.equal(u1.searchParams.get("archived"), null);
    const u2 = new URL(server.requests[1]!.url, "http://x");
    assert.equal(u2.searchParams.get("archived"), "only");
    assert.equal(u2.searchParams.get("limit"), "50");
  } finally {
    await server.close();
  }
});

test("buildQuery skips empty values and joins lists", () => {
  assert.equal(
    buildQuery({ a: "1", b: undefined, c: "", d: null, e: false, f: ["x", "y"], g: [] }),
    "?a=1&e=false&f=x%2Cy",
  );
  assert.equal(buildQuery({}), "");
  assert.equal(buildQuery(undefined), "");
});

test("normalizeCoordinatorUrl", () => {
  assert.equal(normalizeCoordinatorUrl(" https://pifi.example.com/ "), "https://pifi.example.com");
  assert.equal(normalizeCoordinatorUrl("pifi.example.com"), "https://pifi.example.com");
  assert.equal(normalizeCoordinatorUrl("http://127.0.0.1:7400//"), "http://127.0.0.1:7400");
  assert.equal(normalizeCoordinatorUrl("https://x.example/base/?q=1#h"), "https://x.example/base");
  assert.throws(() => normalizeCoordinatorUrl(""), /empty/);
  assert.throws(() => normalizeCoordinatorUrl("ftp://x.example"), /http/);
});
