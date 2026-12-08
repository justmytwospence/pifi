import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimTerminalLogin, getMe, startTerminalLogin } from "../src/lib/api.ts";
import {
  classifyProblem,
  clientConfigPath,
  NotSignedInError,
  pifiCliReady,
  loginDeviceName,
  parseClientConfig,
  pollTerminalLogin,
  readClientConfig,
  resolveConnection,
  type ClientConfig,
  type StoredCredential,
} from "../src/lib/auth.ts";
import { PifiClient } from "../src/lib/client.ts";
import { json, mockServer } from "./helpers.ts";

const clientJson: ClientConfig = {
  coordinatorUrl: "https://pifi.example.com",
  credential: "cj-cred",
  deviceId: "dev_cj",
};
const stored: StoredCredential = {
  coordinatorUrl: "https://pifi.example.com/",
  credential: "rc-cred",
  deviceId: "dev_rc",
};

function ok(res: ReturnType<typeof resolveConnection>) {
  assert.equal(res.ok, true, JSON.stringify(res));
  return (res as Extract<typeof res, { ok: true }>).connection;
}

test("preferences win over everything", () => {
  const c = ok(
    resolveConnection({
      prefs: { coordinatorUrl: "https://other.example.com/", token: " pref-token " },
      stored,
      clientJson,
    }),
  );
  assert.equal(c.source, "preferences");
  assert.equal(c.credential, "pref-token");
  assert.equal(c.coordinatorUrl, "https://other.example.com");
});

test("a preference token without a URL borrows the signed-in coordinator", () => {
  assert.equal(
    ok(resolveConnection({ prefs: { token: "t" }, stored, clientJson })).coordinatorUrl,
    "https://pifi.example.com",
  );
  assert.equal(ok(resolveConnection({ prefs: { token: "t" }, clientJson })).coordinatorUrl, "https://pifi.example.com");
  const none = resolveConnection({ prefs: { token: "t" } });
  assert.equal(none.ok, false);
  assert.equal((none as { reason: string }).reason, "missing-url");
});

test("Raycast sign-in beats client.json", () => {
  const c = ok(resolveConnection({ prefs: {}, stored, clientJson }));
  assert.equal(c.source, "raycast");
  assert.equal(c.credential, "rc-cred");
  assert.equal(c.deviceId, "dev_rc");
  assert.equal(c.coordinatorUrl, "https://pifi.example.com");
});

test("client.json is the fallback", () => {
  const c = ok(resolveConnection({ prefs: {}, stored: null, clientJson }));
  assert.equal(c.source, "client.json");
  assert.equal(c.credential, "cj-cred");
  assert.equal(c.deviceId, "dev_cj");
});

test("a coordinator URL preference only accepts credentials for that coordinator", () => {
  const prefs = { coordinatorUrl: "https://elsewhere.example.com" };
  const res = resolveConnection({ prefs, stored, clientJson });
  assert.equal(res.ok, false);
  assert.equal((res as { reason: string }).reason, "not-configured");
  assert.equal((res as { coordinatorUrl?: string }).coordinatorUrl, "https://elsewhere.example.com");
  // Matching ignores case and a trailing slash.
  const same = ok(
    resolveConnection({ prefs: { coordinatorUrl: "HTTPS://PIFI.example.com/" }, stored: null, clientJson }),
  );
  assert.equal(same.source, "client.json");
});

test("nothing configured", () => {
  const res = resolveConnection({ prefs: {} });
  assert.equal(res.ok, false);
  assert.match((res as { message: string }).message, /Not signed in/);
  // client.json for the sign-in target
  const half = resolveConnection({ prefs: { coordinatorUrl: "https://x.example.com" } });
  assert.equal((half as { coordinatorUrl?: string }).coordinatorUrl, "https://x.example.com");
});

test("empty or blank stored values are ignored", () => {
  const res = resolveConnection({
    prefs: { coordinatorUrl: "  ", token: "  " },
    stored: { coordinatorUrl: "", credential: "" },
    clientJson: null,
  });
  assert.equal(res.ok, false);
});

test("an invalid URL preference is reported", () => {
  const res = resolveConnection({ prefs: { coordinatorUrl: "ftp://x" }, clientJson });
  assert.equal(res.ok, false);
  assert.equal((res as { reason: string }).reason, "invalid-url");
});

test("client.json parsing and reading", () => {
  const dir = mkdtempSync(join(tmpdir(), "pifi-auth-"));
  const path = join(dir, "client.json");
  assert.equal(readClientConfig(path), null);
  writeFileSync(
    path,
    JSON.stringify({ coordinatorUrl: "https://a.example", credential: "c", deviceId: "d", extra: 1 }),
  );
  assert.deepEqual(readClientConfig(path), { coordinatorUrl: "https://a.example", credential: "c", deviceId: "d" });
  writeFileSync(path, "{not json");
  assert.throws(() => readClientConfig(path), /Invalid PiFi client config/);
  writeFileSync(path, JSON.stringify({ coordinatorUrl: "https://a.example" }));
  assert.throws(() => readClientConfig(path), /credential is missing/);
  assert.throws(() => parseClientConfig(null), /expected an object/);
});

test("client.json path: preference, PIFI_CLIENT_CONFIG, XDG, default", () => {
  const home = "/Users/me";
  assert.equal(clientConfigPath(undefined, {}, home), "/Users/me/.config/pifi/client.json");
  assert.equal(clientConfigPath("", { XDG_CONFIG_HOME: "/x" }, home), "/x/pifi/client.json");
  assert.equal(clientConfigPath(undefined, { PIFI_CLIENT_CONFIG: "/env/c.json" }, home), "/env/c.json");
  assert.equal(clientConfigPath("~/alt/c.json", { PIFI_CLIENT_CONFIG: "/env/c.json" }, home), "/Users/me/alt/c.json");
});

test("login device name", () => {
  assert.equal(loginDeviceName("Spencers-MacBook-Pro.local"), "Raycast on Spencers-MacBook-Pro");
  assert.equal(loginDeviceName(""), "Raycast on Mac");
  assert.ok(loginDeviceName("x".repeat(200)).length <= 80);
});

// ---- terminal approval flow against a mock coordinator --------------------------------------

function loginServer(claims: object[]) {
  let claimIndex = 0;
  return mockServer((req, res) => {
    if (req.url === "/api/auth/terminal/start") {
      return json(res, 201, {
        userCode: "BCDF-GHJK",
        pollToken: "poll-secret",
        verifyUrl: "https://pifi.example.com/terminal-login?code=BCDF-GHJK",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        intervalMs: 2000,
      });
    }
    if (req.url === "/api/auth/terminal/claim") {
      const next = claims[Math.min(claimIndex++, claims.length - 1)]!;
      if ("error" in next) return json(res, 401, next);
      return json(res, 200, next);
    }
    if (req.url === "/api/me") {
      return req.headers.authorization === "Bearer issued-credential"
        ? json(res, 200, {
            device: { id: "dev_new", name: "Raycast on Mac" },
            admin: false,
            publicUrl: "https://pifi.example.com",
          })
        : json(res, 401, { error: { code: "unauthorized", message: "no" } });
    }
    json(res, 404, { error: { code: "not_found", message: "nope" } });
  });
}

const noSleep = async () => {};

test("terminal sign-in: start, poll while pending, then done; credential works on /api/me", async () => {
  const server = await loginServer([
    { status: "pending" },
    { status: "pending" },
    { status: "done", deviceId: "dev_new", credential: "issued-credential" },
  ]);
  try {
    const anon = new PifiClient({ coordinatorUrl: server.url });
    const start = await startTerminalLogin(anon, "Raycast on Mac");
    assert.equal(JSON.parse(server.requests[0]!.body).name, "Raycast on Mac");
    assert.equal(start.userCode, "BCDF-GHJK");
    let pending = 0;
    const outcome = await pollTerminalLogin({ claim: (code, token) => claimTerminalLogin(anon, code, token) }, start, {
      sleep: noSleep,
      onPending: () => pending++,
    });
    assert.deepEqual(outcome, { status: "done", deviceId: "dev_new", credential: "issued-credential" });
    assert.equal(pending, 2);
    const claimBody = JSON.parse(server.requests[1]!.body);
    assert.deepEqual(claimBody, { userCode: "BCDF-GHJK", pollToken: "poll-secret" });
    assert.equal(server.requests[0]!.headers.authorization, undefined);

    const authed = new PifiClient({
      coordinatorUrl: server.url,
      credential: outcome.status === "done" ? outcome.credential : "",
    });
    assert.equal((await getMe(authed)).device.name, "Raycast on Mac");
  } finally {
    await server.close();
  }
});

test("terminal sign-in: denied", async () => {
  const server = await loginServer([{ status: "pending" }, { status: "denied" }]);
  try {
    const anon = new PifiClient({ coordinatorUrl: server.url });
    const start = await startTerminalLogin(anon, "n");
    const outcome = await pollTerminalLogin({ claim: (c, t) => claimTerminalLogin(anon, c, t) }, start, {
      sleep: noSleep,
    });
    assert.deepEqual(outcome, { status: "denied" });
  } finally {
    await server.close();
  }
});

test("terminal sign-in: a 401 from claim means the request expired", async () => {
  const server = await loginServer([
    { status: "pending" },
    { error: { code: "unauthorized", message: "Unknown or expired sign-in" } },
  ]);
  try {
    const anon = new PifiClient({ coordinatorUrl: server.url });
    const start = await startTerminalLogin(anon, "n");
    const outcome = await pollTerminalLogin({ claim: (c, t) => claimTerminalLogin(anon, c, t) }, start, {
      sleep: noSleep,
    });
    assert.deepEqual(outcome, { status: "expired" });
  } finally {
    await server.close();
  }
});

test("terminal sign-in: expiry time and cancellation", async () => {
  const claim = async () => ({ status: "pending" }) as const;
  const login = { userCode: "A", pollToken: "p", expiresAt: new Date(1000).toISOString(), intervalMs: 10 };
  assert.deepEqual(await pollTerminalLogin({ claim }, login, { sleep: noSleep, now: () => 10_000_000 }), {
    status: "expired",
  });

  const ctrl = new AbortController();
  let polls = 0;
  const outcome = await pollTerminalLogin(
    {
      claim: async () => {
        polls++;
        return { status: "pending" } as const;
      },
    },
    { ...login, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    { sleep: async () => ctrl.abort(), signal: ctrl.signal },
  );
  assert.deepEqual(outcome, { status: "cancelled" });
  assert.equal(polls, 1);
});

test("terminal sign-in: gives up after repeated network errors, tolerates a blip", async () => {
  const login = {
    userCode: "A",
    pollToken: "p",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    intervalMs: 10,
  };
  let calls = 0;
  const flaky = {
    claim: async () => {
      if (++calls === 1) throw new Error("blip");
      return { status: "denied" } as const;
    },
  };
  assert.deepEqual(await pollTerminalLogin(flaky, login, { sleep: noSleep }), { status: "denied" });
  await assert.rejects(
    pollTerminalLogin({ claim: async () => Promise.reject(new Error("down")) }, login, { sleep: noSleep }),
    /down/,
  );
});

test("classifyProblem", async () => {
  const none = resolveConnection({ prefs: {} });
  assert.equal(none.ok, false);
  assert.equal(
    classifyProblem(new NotSignedInError(none as Extract<typeof none, { ok: false }>)).kind,
    "not-signed-in",
  );

  const server = await mockServer((req, res) =>
    req.url === "/api/me"
      ? json(res, 401, { error: { code: "unauthorized", message: "x" } })
      : json(res, 500, { error: { code: "internal", message: "Internal error" } }),
  );
  const url = server.url;
  try {
    const client = new PifiClient({ coordinatorUrl: url, credential: "c" });
    const unauthorized = await client.get("/api/me").catch((e: unknown) => e);
    assert.equal(classifyProblem(unauthorized).kind, "unauthorized");
    const failed = await client.get("/api/other").catch((e: unknown) => e);
    assert.deepEqual([classifyProblem(failed).kind, classifyProblem(failed).message], ["error", "Internal error"]);
  } finally {
    await server.close();
  }
  const offline = await new PifiClient({ coordinatorUrl: url, credential: "c" })
    .get("/api/me")
    .catch((e: unknown) => e);
  assert.equal(classifyProblem(offline).kind, "offline");
  assert.equal(classifyProblem("boom").kind, "error");
});

test("pifiCliReady: client.json must exist and be for this coordinator", () => {
  const path = "/home/me/.config/pifi/client.json";
  assert.deepEqual(pifiCliReady("https://pifi.example.com", clientJson, path), { ok: true });
  assert.deepEqual(pifiCliReady("https://PIFI.example.com/", clientJson, path), { ok: true });
  const missing = pifiCliReady("https://pifi.example.com", null, path);
  assert.equal(missing.ok, false);
  assert.match((missing as { message: string }).message, /pifi login --coordinator https:\/\/pifi\.example\.com/);
  const other = pifiCliReady("https://other.example.com", clientJson, path);
  assert.equal(other.ok, false);
  assert.match((other as { message: string }).message, /not https:\/\/other\.example\.com/);
});
