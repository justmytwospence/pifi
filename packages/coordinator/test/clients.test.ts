// @module-tag slow
import {
  type AutomationItem,
  OPEN_TOO_MANY,
  type OpenTarget,
  type ServerToClient,
  type Session,
  type Workspace,
} from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { OPEN_LOST, resolveOpenTarget } from "../src/client-open.js";
import {
  enrollDevice,
  enrollHost,
  FakeClient,
  hostSession,
  startCoordinator,
  type TestCoordinator,
  until,
} from "./helpers.js";
import { cleanupHarness, fullCapabilities, type Harness, setupHarness } from "./task-helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const ID = "herdr:default@mac";
const enc = encodeURIComponent;
const report = (over: Record<string, unknown> = {}) => ({
  kind: "herdr",
  name: "default",
  machine: "mac",
  ...over,
});
const put = (c: TestCoordinator, b: Record<string, unknown>, id = ID) =>
  c.admin("PUT", `/api/clients/${enc(id)}`, b);
const bind = (c: TestCoordinator, b: Record<string, unknown>, id = ID) =>
  c.admin("PUT", `/api/clients/${enc(id)}/binding`, b);
const events = (c: TestCoordinator) =>
  (c.c.store as any).db
    .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'client.updated'")
    .get().n as number;
const scope = async (c: TestCoordinator, name = "work") =>
  (await c.admin("POST", "/api/scopes", { name })).body.id as string;

describe("clients", () => {
  it("a report registers a client that mirrors nothing, and writes again only on change", async () => {
    t = await startCoordinator();
    const r = await put(t, report());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: ID,
      mirror: "none",
      scopeId: null,
      bindingSetAt: null,
      shows: [],
      hostId: null,
      deviceId: "dev_localadmin",
    });
    await put(t, report());
    expect(events(t)).toBe(1);
    await put(t, report({ shows: ["ses_1"] }));
    expect(events(t)).toBe(2);
    await put(t, report());
    expect(events(t)).toBe(2);
    expect(t.c.store.clients.require(ID).shows).toEqual(["ses_1"]);
    t.clock.advance(5 * 60_000);
    await put(t, report());
    expect(events(t)).toBe(3);
    expect((await t.admin("GET", "/api/clients")).body).toHaveLength(1);
    expect((await t.admin("DELETE", `/api/clients/${enc(ID)}`)).status).toBe(200);
    expect((await t.admin("GET", "/api/clients")).body).toHaveLength(0);
  });

  it("a seed records the binding once; a report never changes a recorded one", async () => {
    t = await startCoordinator();
    const work = await scope(t);
    const other = await scope(t, "other");
    expect((await put(t, report({ seed: { mirror: "scope", scopeId: work } }))).body).toMatchObject(
      {
        mirror: "scope",
        scopeId: work,
        bindingSetAt: expect.any(String),
      },
    );
    expect(
      (await put(t, report({ seed: { mirror: "scope", scopeId: other } }))).body,
    ).toMatchObject({
      mirror: "scope",
      scopeId: work,
    });
    await bind(t, { mirror: "all" });
    expect((await put(t, report({ seed: { mirror: "none" } }))).body).toMatchObject({
      mirror: "all",
      scopeId: null,
    });
  });

  it("a seed of none is recorded too, so a later seed does not apply", async () => {
    t = await startCoordinator();
    const work = await scope(t);
    await put(t, report({ seed: { mirror: "none" } }));
    const r = await put(t, report({ seed: { mirror: "scope", scopeId: work } }));
    expect(r.body).toMatchObject({ mirror: "none", bindingSetAt: expect.any(String) });
  });

  it("binding is recorded by id, survives renaming, and creates an unseen client", async () => {
    t = await startCoordinator();
    const work = await scope(t);
    const r = await bind(t, { mirror: "scope", scopeId: work }, "tmux:dev@box");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: "tmux:dev@box",
      kind: "tmux",
      name: "dev",
      machine: "box",
      mirror: "scope",
      scopeId: work,
    });
    await t.admin("PATCH", `/api/scopes/${work}`, { name: "renamed" });
    expect(t.c.store.clients.require("tmux:dev@box").scopeId).toBe(work);
    expect((await bind(t, { mirror: "everything" })).status).toBe(400);
    expect((await bind(t, { mirror: "scope" })).status).toBe(400);
    expect((await bind(t, { mirror: "all", scopeId: work })).status).toBe(400);
    expect((await bind(t, { mirror: "scope", scopeId: "viw_nope" })).status).toBe(404);
    expect((await bind(t, { mirror: "all" }, "Screen:x@y")).status).toBe(400);
  });

  it("rejects an id that does not match, and an unknown seeded scope", async () => {
    t = await startCoordinator();
    expect((await put(t, report(), "herdr:other@mac")).status).toBe(400);
    expect((await put(t, report({ seed: { mirror: "scope", scopeId: "viw_nope" } }))).status).toBe(
      404,
    );
  });

  it("keeps a known host id and drops an unknown one", async () => {
    t = await startCoordinator();
    const host = await enrollHost(t);
    expect((await put(t, report({ hostId: host.hostId }))).body.hostId).toBe(host.hostId);
    expect((await put(t, report({ hostId: "hst_nope" }))).body.hostId).toBeNull();
  });

  it("deleting the scope makes its clients mirror nothing, not everything", async () => {
    t = await startCoordinator();
    const work = await scope(t);
    await bind(t, { mirror: "scope", scopeId: work });
    await t.admin("DELETE", `/api/scopes/${work}`);
    expect(t.c.store.clients.require(ID)).toMatchObject({ mirror: "none", scopeId: null });
  });

  it("revoking the device keeps the client and its binding; snapshots include clients", async () => {
    t = await startCoordinator();
    const work = await scope(t);
    const device = await enrollDevice(t);
    const r = await t.api("PUT", `/api/clients/${enc(ID)}`, {
      body: report({ seed: { mirror: "scope", scopeId: work } }),
      token: device.credential,
    });
    expect(r.status).toBe(200);
    expect(t.c.store.syncState().clients).toHaveLength(1);
    await t.admin("POST", `/api/devices/${device.deviceId}/revoke`);
    expect(t.c.store.clients.get(ID)).toMatchObject({ mirror: "scope", scopeId: work });
  });

  it("accepts a kind PiFi ships no module for", async () => {
    t = await startCoordinator();
    const id = "zellij:main@mac";
    const r = await put(t, { kind: "zellij", name: "main", machine: "mac" }, id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, kind: "zellij", mirror: "none" });
    expect((await bind(t, { mirror: "all" }, id)).body).toMatchObject({ kind: "zellij" });
    expect((await put(t, { kind: "Zellij", name: "main", machine: "mac" }, id)).status).toBe(400);
  });
});

const LAYOUT = "Repository → worktree → tab";
type OpenReq = Extract<ServerToClient, { type: "client.open.request" }>;
type Answer = (req: OpenReq) => { sessionId: string; status: string; reason?: string }[] | null;

let h: Harness | undefined;
afterEach(async () => {
  await cleanupHarness(h);
  h = undefined;
});

/** A daemon socket that reported the client and registered Open once on its socket. */
async function daemon(
  tc: TestCoordinator,
  token: string,
  id = ID,
  answer: Answer = (r) =>
    r.sessionIds.map((sessionId) => ({
      sessionId,
      status: r.phase === "preview" ? "open" : "opened",
    })),
) {
  const [kind, rest] = id.split(":") as [string, string];
  const [name, machine] = rest.split("@") as [string, string];
  const put = await tc.api("PUT", `/api/clients/${enc(id)}`, {
    body: { kind, name, machine },
    token,
  });
  expect(put.status).toBe(200);
  const c = await FakeClient.connect(tc, { token });
  await c.hello(null);
  const d = { c, requests: [] as OpenReq[], answer, register: () => undefined as unknown };
  c.ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as ServerToClient;
    if (m.type !== "client.open.request") return;
    d.requests.push(m);
    const rows = d.answer(m);
    if (rows) {
      c.send({
        type: "client.open.result",
        requestId: m.requestId,
        clientId: m.clientId,
        phase: m.phase,
        rows,
      });
    }
  });
  d.register = () =>
    c.send({ type: "client.open.register", clientId: id, version: 1, layout: LAYOUT });
  d.register();
  return d;
}

const broker = (tc: TestCoordinator) => tc.c.ctx.clientHub.open;
const destination = (tc: TestCoordinator, id = ID) =>
  broker(tc)
    .destinations()
    .find((d) => d.clientId === id);
const preview = (tc: TestCoordinator, target: Record<string, unknown>, id = ID) =>
  tc.admin("POST", `/api/clients/${enc(id)}/open-preview`, { target });
const confirm = (tc: TestCoordinator, body: Record<string, unknown>, id = ID) =>
  tc.admin("POST", `/api/clients/${enc(id)}/open`, body);

async function openWorld() {
  h = await setupHarness({ capabilities: fullCapabilities({ terminal: true }) });
  const { store } = h.t.c;
  const checkoutId = store.checkouts.list()[0]!.id;
  const ws = (id: string, branch: string) =>
    store.putWorkspace({
      id,
      checkoutId,
      projectId: h!.project.id,
      hostId: h!.creds.hostId,
      path: `/repos/app-${branch}`,
      branch,
      baseBranch: "main",
      provenance: "managed",
      git: { dirty: false, changedFiles: 0, ahead: 0, behind: 0, unmerged: false },
      setup: { state: "none", log: "" },
      archivedAt: null,
      updatedAt: store.nowIso(),
    } as Workspace);
  const session = async (id: string, over: Partial<Session> = {}) => {
    await h!.host.event("session.updated", hostSession(id, { terminal: true }));
    return store.putSession({
      ...store.sessions.require(id),
      projectId: h!.project.id,
      terminal: true,
      runtime: "idle",
      title: `Title ${id}`,
      ...over,
    });
  };
  return { store, ws, session };
}

describe("open once", () => {
  it("previews a project's live terminals in the chosen client, then opens a confirmed subset once", async () => {
    const { store, ws, session } = await openWorld();
    const t = h!.t;
    ws("wsp_a", "feat-a");
    await session("ses_a", { workspaceId: "wsp_a" });
    await session("ses_extra", { workspaceId: "wsp_a", runtime: "running" });
    await session("ses_stopped", { runtime: "stopped" });
    await session("ses_starting", { runtime: "starting" });
    await session("ses_plain", { terminal: false });
    await session("ses_archived", { archivedAt: store.nowIso() });
    await session("ses_hand", { terminal: false, external: { client: ID } });
    await session("ses_elsewhere", { terminal: false, external: { client: "tmux:x@y" } });

    const dev = await enrollDevice(t, "cli");
    expect((await t.admin("GET", "/api/clients/open-destinations")).body).toEqual([]);
    // Reported and connected, but never registered: an older daemon.
    await t.api("PUT", `/api/clients/${enc(ID)}`, { body: report(), token: dev.credential });
    const old = await FakeClient.connect(t, { token: dev.credential });
    await old.hello(null);
    expect(destination(t)).toMatchObject({ available: false, reason: "Client update required" });
    old.close();
    await until(() => destination(t)?.reason === "Not connected");
    expect((await preview(t, { kind: "project", id: h!.project.id })).status).toBe(409);

    const d = await daemon(t, dev.credential, ID, (r) =>
      r.phase === "preview"
        ? r.sessionIds.map((sessionId) => ({
            sessionId,
            status: sessionId === "ses_extra" ? "already" : "open",
          }))
        : [{ sessionId: r.sessionIds[0]!, status: "opened" }],
    );
    await until(() => destination(t)?.available === true);
    const dests = await t.admin("GET", "/api/clients/open-destinations");
    expect(dests.headers.get("cache-control")).toBe("private, no-store");
    expect(dests.body).toEqual([
      {
        clientId: ID,
        kind: "herdr",
        name: "default",
        machine: "mac",
        available: true,
        reason: null,
        layout: LAYOUT,
      },
    ]);

    const p = await preview(t, { kind: "project", id: h!.project.id });
    expect(p.status).toBe(200);
    expect(p.headers.get("cache-control")).toBe("private, no-store");
    // Only live terminal sessions are sent to the daemon, never dormant ones.
    expect(d.requests).toHaveLength(1);
    expect(d.requests[0]).toMatchObject({ phase: "preview", clientId: ID });
    expect([...d.requests[0]!.sessionIds].sort()).toEqual(["ses_a", "ses_extra"]);
    expect(p.body).toMatchObject({ clientId: ID, layout: LAYOUT, notStarted: 0 });
    const rows = Object.fromEntries(
      p.body.entries.map((e: { sessionId: string; status: string }) => [e.sessionId, e]),
    );
    expect(rows.ses_a).toMatchObject({
      status: "open",
      title: "Title ses_a",
      project: "App",
      branch: "feat-a",
    });
    expect(rows.ses_extra).toMatchObject({ status: "already", branch: "feat-a" });
    expect(rows.ses_hand).toMatchObject({ status: "already" });
    expect(rows.ses_elsewhere).toMatchObject({ status: "unavailable" });
    expect(rows.ses_archived).toBeUndefined();
    expect(Object.fromEntries(p.body.excluded.map((x: any) => [x.reason, x.count]))).toEqual({
      Stopped: 1,
      Starting: 1,
      "Not a terminal session": 1,
    });

    // Only rows the preview marked open; never another device's preview.
    expect(
      (await confirm(t, { previewId: p.body.previewId, sessionIds: ["ses_extra"] })).status,
    ).toBe(400);
    expect(
      (await confirm(t, { previewId: p.body.previewId, sessionIds: ["ses_a", "ses_a"] })).status,
    ).toBe(400);
    const browser = await enrollDevice(t, "terminal", "other");
    const foreign = await t.api("POST", `/api/clients/${enc(ID)}/open`, {
      body: { previewId: p.body.previewId, sessionIds: ["ses_a"] },
      token: browser.credential,
    });
    expect(foreign.status).toBe(409);
    expect(foreign.body.error.message).toContain("Refresh preview");

    const ok = await confirm(t, { previewId: p.body.previewId, sessionIds: ["ses_a"] });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ state: "opening" });
    const requestId = ok.body.requestId as string;
    await until(() => d.requests.length === 2);
    expect(d.requests[1]).toMatchObject({ phase: "open", requestId, sessionIds: ["ses_a"] });
    const receipt = async () =>
      (await t.admin("GET", `/api/clients/${enc(ID)}/open/${requestId}`)).body;
    await until(() => broker(t).result("dev_localadmin", ID, requestId).state === "complete");
    expect(await receipt()).toEqual({
      requestId,
      state: "complete",
      entries: [expect.objectContaining({ sessionId: "ses_a", status: "opened" })],
    });
    // A repeat returns the original request without sending again; the receipt is private.
    const again = await confirm(t, { previewId: p.body.previewId, sessionIds: ["ses_a"] });
    expect(again.status).toBe(202);
    expect(again.body.requestId).toBe(requestId);
    expect(d.requests).toHaveLength(2);
    expect(
      (
        await t.api("GET", `/api/clients/${enc(ID)}/open/${requestId}`, {
          token: browser.credential,
        })
      ).status,
    ).toBe(404);
    // A late or forged answer changes nothing.
    d.c.send({
      type: "client.open.result",
      requestId,
      clientId: ID,
      phase: "open",
      rows: [{ sessionId: "ses_a", status: "failed" }],
    });
    await new Promise((r) => setTimeout(r, 50));
    expect((await receipt()).entries[0].status).toBe("opened");
    // Opening never changes the binding.
    expect(store.clients.require(ID)).toMatchObject({ mirror: "none", scopeId: null });
    d.c.close();
  });

  it("resolves sessions, scopes and runs exactly, and leaves out what cannot attach", async () => {
    const { store, ws, session } = await openWorld();
    const ctx = h!.t.c.ctx;
    const ids = (target: OpenTarget) =>
      resolveOpenTarget(ctx, target)
        .sessions.map((s) => s.id)
        .sort();
    ws("wsp_run", "run-branch");
    ws("wsp_issue", "issue-7");
    await session("ses_run", { workspaceId: "wsp_run" });
    await session("ses_extra", { workspaceId: "wsp_run" });
    await session("ses_issue", { workspaceId: "wsp_issue" });
    await session("ses_other", {});
    await session("ses_ro", { readOnly: true });

    expect(ids({ kind: "session", id: "ses_run" })).toEqual(["ses_run"]);
    expect(() => resolveOpenTarget(ctx, { kind: "session", id: "ses_nope" })).toThrow(
      "Session not found",
    );
    expect(() => resolveOpenTarget(ctx, { kind: "project", id: "prj_nope" })).toThrow();
    expect(() => resolveOpenTarget(ctx, { kind: "scope", id: "viw_nope" })).toThrow();
    expect(() => resolveOpenTarget(ctx, { kind: "run", id: "wki_nope" })).toThrow(
      "Batch not found",
    );
    expect(resolveOpenTarget(ctx, { kind: "session", id: "ses_ro" }).excluded).toEqual(
      new Map([["Read-only", 1]]),
    );

    // A pinned scope holds its pins; a GitHub scope its issue branches and live sessions.
    const now = store.nowIso();
    store.putScope({
      id: "viw_pins",
      name: "pins",
      mode: "pinned",
      projectIds: null,
      hostIds: null,
      sessionIds: ["ses_other"],
      source: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(ids({ kind: "scope", id: "viw_pins" })).toEqual(["ses_other"]);
    store.putScope({
      id: "viw_gh",
      name: "gh",
      mode: "all",
      projectIds: [h!.project.id],
      hostIds: null,
      sessionIds: [],
      source: {
        kind: "github",
        owner: "me",
        repositories: null,
        board: null,
        writeBack: false,
        moveShared: false,
        enabled: false,
        login: null,
        lastSyncedAt: null,
        lastError: null,
      },
      createdAt: now,
      updatedAt: now,
    });
    store.putIssue({
      id: "viw_gh:I_7",
      scopeId: "viw_gh",
      itemId: "I_7",
      projectId: h!.project.id,
      repository: "me/app",
      number: 7,
      title: "Seven",
      url: "https://github.com/me/app/issues/7",
      assignees: [],
      branches: [],
      branch: "issue-7",
      workspaceId: null,
      pullRequest: null,
      board: null,
      updatedAt: now,
    });
    await session("ses_issue_stopped", { workspaceId: "wsp_issue", runtime: "stopped" });
    const gh = resolveOpenTarget(ctx, { kind: "scope", id: "viw_gh" });
    expect(gh.sessions.map((s) => s.id).sort()).toEqual([
      "ses_extra",
      "ses_issue",
      "ses_other",
      "ses_run",
    ]);
    expect(gh.excluded.get("Stopped")).toBe(1);

    // A run: its exact sessions, others on their worktrees, and changes not started yet.
    const a = await h!.t.admin("POST", "/api/automations", {
      projectId: h!.project.id,
      name: "Issues",
      enabled: false,
      trigger: { kind: "manual" },
      template: { title: "{{item.title}}", objective: "", acceptanceCriteria: [], priority: 2 },
      sources: [{ kind: "issues", since: "all", statuses: ["Todo"] }],
      recipe: { kind: "staged", coordinate: true },
    });
    expect(a.status).toBe(201);
    const ref = (n: number) => ({
      nodeId: `I_${n}`,
      repository: "me/app",
      number: n,
      title: `Issue ${n}`,
      url: `https://github.com/me/app/issues/${n}`,
    });
    const item = (n: number, over: Partial<AutomationItem>) =>
      store.automationItems.upsert({
        ...baseItem(a.body.id, h!.project.id, n, now),
        subject: { kind: "issue", ...ref(n), also: [] },
        ...over,
      } as AutomationItem);
    const seed = "wki_seed";
    const grouped = { phase: "grouped" as const, seedId: seed, title: "C", reason: "", after: [] };
    item(1, { id: seed, coordination: grouped, state: "running", sessionId: "ses_run" });
    item(2, { id: "wki_two", coordination: grouped, state: "queued" });
    item(3, { id: "wki_three", coordination: grouped, state: "queued" });
    const run = resolveOpenTarget(ctx, { kind: "run", id: seed });
    expect(run.sessions.map((s) => s.id).sort()).toEqual(["ses_extra", "ses_run"]);
    expect(run.notStarted).toBe(2);
    store.automationItems.upsert({
      ...store.automationItems.require(seed),
      batchDiscardedAt: now,
    });
    expect(() => resolveOpenTarget(ctx, { kind: "run", id: seed })).toThrow("discarded");

    // An offline host's sessions are left out, counted.
    await h!.host.close();
    expect(resolveOpenTarget(ctx, { kind: "session", id: "ses_run" }).excluded).toEqual(
      new Map([["Host offline", 1]]),
    );
  });

  it("refuses more than 100 live sessions", async () => {
    const { store, session } = await openWorld();
    const first = await session("ses_0");
    for (let i = 1; i <= 100; i++)
      store.putSession({
        ...first,
        id: `ses_${i}`,
        nativeHandle: { sessionId: `n${i}`, sessionFile: `/tmp/n${i}.jsonl` },
      });
    const dev = await enrollDevice(h!.t, "cli");
    const d = await daemon(h!.t, dev.credential);
    await until(() => destination(h!.t)?.available === true);
    const r = await preview(h!.t, { kind: "project", id: h!.project.id });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe(OPEN_TOO_MANY);
    expect(d.requests).toHaveLength(0);
    d.c.close();
  });

  it("marks unanswered rows unconfirmed on timeout or disconnect and rejects stale previews", async () => {
    const { session } = await openWorld();
    const t = h!.t;
    await session("ses_a");
    await session("ses_b");
    broker(t).timing.openWaitMs = 100;
    broker(t).timing.previewWaitMs = 100;
    const dev = await enrollDevice(t, "cli");
    const d = await daemon(t, dev.credential, ID, (r) =>
      r.phase === "preview"
        ? r.sessionIds.map((sessionId) => ({ sessionId, status: "open" }))
        : null,
    );
    await until(() => destination(t)?.available === true);
    const target = { kind: "project", id: h!.project.id };

    // Timeout: nothing answered the open.
    const p1 = (await preview(t, target)).body;
    const r1 = (await confirm(t, { previewId: p1.previewId, sessionIds: ["ses_a"] })).body;
    await new Promise((r) => setTimeout(r, 200));
    expect((await t.admin("GET", `/api/clients/${enc(ID)}/open/${r1.requestId}`)).body).toEqual({
      requestId: r1.requestId,
      state: "unknown",
      entries: [
        expect.objectContaining({ sessionId: "ses_a", status: "unconfirmed", reason: OPEN_LOST }),
      ],
    });

    // An expired preview, and one whose session stopped meanwhile.
    const p2 = (await preview(t, target)).body;
    t.clock.advance(61_000);
    const expired = await confirm(t, { previewId: p2.previewId, sessionIds: ["ses_a"] });
    expect(expired.status).toBe(409);
    expect(expired.body.error.message).toContain("Refresh preview");
    const p3 = (await preview(t, target)).body;
    const { store } = t.c;
    store.putSession({ ...store.sessions.require("ses_b"), runtime: "stopped" });
    const partial = await confirm(t, { previewId: p3.previewId, sessionIds: ["ses_a", "ses_b"] });
    expect(partial.status).toBe(202);
    expect(partial.body.entries).toEqual([
      expect.objectContaining({ sessionId: "ses_a", status: "open" }),
      expect.objectContaining({ sessionId: "ses_b", status: "unavailable", reason: "Stopped" }),
    ]);
    expect(d.requests.at(-1)).toMatchObject({ phase: "open", sessionIds: ["ses_a"] });

    // Disconnect: the open is lost and previews of that socket are stale.
    store.putSession({ ...store.sessions.require("ses_b"), runtime: "idle" });
    const p4 = (await preview(t, target)).body;
    d.c.close();
    await until(
      () => broker(t).result("dev_localadmin", ID, partial.body.requestId).state === "unknown",
    );
    expect((await confirm(t, { previewId: p4.previewId, sessionIds: ["ses_b"] })).status).toBe(409);
    expect((await preview(t, target)).status).toBe(409);

    // A silent daemon makes the preview time out.
    const silent = await daemon(t, dev.credential, ID, () => null);
    await until(() => destination(t)?.available === true);
    expect((await preview(t, target)).status).toBe(503);
    silent.c.close();
  });

  it("sends to the exact registered socket, refuses ambiguity and clears on forget and revoke", async () => {
    const { session } = await openWorld();
    const t = h!.t;
    await session("ses_a");
    const other = "herdr:second@mac";
    const dev = await enrollDevice(t, "cli");
    const one = await daemon(t, dev.credential, ID);
    const two = await daemon(t, dev.credential, other);
    await until(
      () => destination(t)?.available === true && destination(t, other)?.available === true,
    );
    const target = { kind: "session", id: "ses_a" };
    expect((await preview(t, target, other)).status).toBe(200);
    expect(one.requests).toHaveLength(0);
    expect(two.requests).toHaveLength(1);

    // A foreign socket's answer for another client's request is ignored.
    one.answer = () => null;
    const pending = preview(t, target);
    await until(() => one.requests.length === 1);
    const req = one.requests[0]!;
    two.c.send({
      type: "client.open.result",
      requestId: req.requestId,
      clientId: ID,
      phase: "preview",
      rows: [{ sessionId: "ses_a", status: "already" }],
    });
    one.c.send({
      type: "client.open.result",
      requestId: req.requestId,
      clientId: ID,
      phase: "preview",
      rows: [{ sessionId: "ses_a", status: "open" }],
    });
    const answered = await pending;
    expect(answered.body.entries[0]).toMatchObject({ sessionId: "ses_a", status: "open" });

    // A second socket registering the same client makes it ambiguous until one goes.
    const dup = await daemon(t, dev.credential, ID);
    await until(() => destination(t)?.available === false);
    expect(destination(t)?.reason).toContain("twice");
    expect((await preview(t, target)).status).toBe(409);
    expect(
      (await confirm(t, { previewId: answered.body.previewId, sessionIds: ["ses_a"] })).status,
    ).toBe(409);
    dup.c.close();
    await until(() => destination(t)?.available === true);

    // A registration from a device that does not own the client is refused.
    const stranger = await enrollDevice(t, "cli", "stranger");
    const s = await FakeClient.connect(t, { token: stranger.credential });
    await s.hello(null);
    s.send({ type: "client.open.register", clientId: other, version: 1, layout: LAYOUT });
    s.send({ type: "ping" });
    await s.inbox.waitFor((m) => m.type === "pong");
    expect(destination(t, other)?.available).toBe(true);
    s.close();

    // Forgetting a client ends its registration.
    await t.admin("DELETE", `/api/clients/${enc(other)}`);
    expect(destination(t, other)).toBeUndefined();
    await t.api("PUT", `/api/clients/${enc(other)}`, {
      body: { kind: "herdr", name: "second", machine: "mac" },
      token: dev.credential,
    });
    expect(destination(t, other)).toMatchObject({ available: false });

    // A report from another device reassigns the client: the old registration ends.
    await t.api("PUT", `/api/clients/${enc(ID)}`, { body: report(), token: stranger.credential });
    expect(destination(t)?.available).toBe(false);
    await t.api("PUT", `/api/clients/${enc(ID)}`, { body: report(), token: dev.credential });
    expect(destination(t)?.available).toBe(false);
    one.register();
    await until(() => destination(t)?.available === true);

    // Revoking the device clears every registration it made.
    await t.admin("POST", `/api/devices/${dev.deviceId}/revoke`);
    await until(() => destination(t)?.available === false);
    expect(destination(t)?.reason).toBe("Not connected");
  });
});

function baseItem(automationId: string, projectId: string, n: number, at: string) {
  return {
    id: `wki_${n}`,
    automationId,
    key: `issue:I_${n}`,
    attempt: 1,
    projectId,
    title: `Issue ${n}`,
    coordination: null,
    state: "queued",
    stage: null,
    level: "pr",
    reached: "none",
    declaredBranch: null,
    aliases: [],
    combined: [],
    parent: null,
    baseHead: null,
    decisionId: null,
    gateStage: null,
    pending: [],
    blocked: null,
    resumeState: null,
    restoreHead: null,
    refreshedAt: null,
    fixes: 0,
    proposal: null,
    hold: null,
    waitReason: null,
    note: null,
    occurrenceId: null,
    taskId: null,
    sessionId: null,
    hostId: null,
    branch: null,
    base: null,
    head: null,
    pullRequest: null,
    previewUrl: null,
    checks: null,
    costUsd: null,
    startedAt: at,
    endedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}
