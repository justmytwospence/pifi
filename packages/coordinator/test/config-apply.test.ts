// @module-tag slow
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WORKTREE_DIR } from "@pifi/protocol";
import {
  connectFixtureCatalog,
  FakeRepositoryProvider,
  fixtureRepository,
} from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { serverHash } from "../src/index.js";
import { requireService } from "../src/services.js";
import { startCoordinator, type TestCoordinator, tempDir } from "./helpers.js";

let t: TestCoordinator | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const BASE = `version: 1
settings:
  sessions:
    keepUnreadDays: 9
  automations:
    maxConcurrent: 2
profiles:
  Fast:
    model: haiku
policies:
  rules:
    ask first:
      scope: server
      phases: [tool_call]
      priority: 10
      enabled: true
      expression: '{"verdict":"ASK","reason":"look"}'
projects:
  me/app:
    setupCommand: make
    delivery:
      base: develop
      publishHours:
        timezone: America/Los_Angeles
        spans:
          - { days: [mon], start: "17:00", end: "24:00" }
          - { days: [tue, wed, thu], start: "00:00", end: "24:00" }
scopes:
  work:
    mode: pinned
    projects: [me/app]
automations:
  workdays:
    project: me/app
    profile: Fast
    template: { title: Tidy, objective: Do it }
    limits:
      activeHours:
        timezone: America/Los_Angeles
        spans:
          - { days: [tue, wed, thu], start: "04:00", end: "08:00" }
`;

async function start(
  yaml: string | null,
  env: Record<string, string | undefined> = {},
  extra: {
    pollMs?: number;
    retryMs?: number;
    serverHash?: string;
    provider?: FakeRepositoryProvider;
  } = {},
) {
  const dir = tempDir("pifi-config-");
  const file = join(dir, "config");
  mkdirSync(file);
  if (yaml !== null) writeFileSync(join(file, "pifi.yaml"), yaml);
  const { provider, ...file_ } = extra;
  t = await startCoordinator({
    configFile: { path: file, serverHash: file_.serverHash ?? null, env, pollMs: 0, ...file_ },
    ...(provider ? { repositoryProvider: provider } : {}),
  });
  const { store } = t.c;
  store.putProject({
    id: "prj_app",
    name: "me/app",
    repoIdentity: "https://github.com/me/app",
    defaultProfileId: null,
    defaultHostId: null,
    maxConcurrentRuns: 1,
    automationEnabled: true,
    setupCommand: null,
    checks: [],
    workspaceSharing: "single_writer",
    worktreeDir: DEFAULT_WORKTREE_DIR,
    ensureSessions: false,
    removeLanded: false,
    createdAt: store.nowIso(),
    updatedAt: store.nowIso(),
  });
  return {
    file: join(file, "pifi.yaml"),
    write: (text: string) => writeFileSync(join(file, "pifi.yaml"), text),
    reload: () => t!.c.reloadConfig(),
  };
}

describe("pifi.yaml applied by the coordinator", () => {
  it("applies what the file declares and reports it", async () => {
    const f = await start(BASE);
    const status = await f.reload();
    expect(status).toMatchObject({ state: "ok", error: null, warnings: [] });
    const { store } = t!.c;
    const fast = store.profiles.list().find((p) => p.name === "Fast");
    expect(fast?.model).toBe("haiku");
    expect(requireService(t!.c.ctx, "automationEngine").settings().maxConcurrent).toBe(2);
    expect((await t!.admin("GET", "/api/settings/sessions")).body.keepUnreadDays).toBe(9);
    const project = store.projects.require("prj_app");
    expect(project.setupCommand).toBe("make");
    expect(project.delivery?.base).toBe("develop");
    expect(project.delivery?.publishHours?.spans).toEqual([
      { days: [1], start: "17:00", end: "24:00" },
      { days: [2, 3, 4], start: "00:00", end: "24:00" },
    ]);
    const scope = store.scopes.list().find((s) => s.name === "work");
    expect(scope).toMatchObject({ mode: "pinned", projectIds: ["prj_app"] });
    const automation = store.automations.list().find((a) => a.name === "workdays");
    expect(automation).toMatchObject({ projectId: "prj_app", profileId: fast?.id, enabled: true });
    expect(automation?.limits.activeHours?.spans).toEqual([
      { days: [2, 3, 4], start: "04:00", end: "08:00" },
    ]);
    const rule = requireService(t!.c.ctx, "policies")
      .listRules()
      .find((r) => r.name === "ask first");
    expect(rule).toMatchObject({ scope: "server", priority: 10, builtIn: false });
    const got = (await t!.admin("GET", "/api/config")).body;
    expect(got.managed.automations).toEqual([automation?.id]);
    expect(got.managed.profiles).toEqual([fast?.id]);
    expect(got.managed.projects.prj_app).toEqual(
      expect.arrayContaining(["setupCommand", "delivery.base", "delivery.publishHours"]),
    );
    expect(got.managed.settings.sessions).toEqual(["keepUnreadDays"]);
  });

  it("refuses changes to what it declares, naming the file, and leaves the rest open", async () => {
    const f = await start(BASE);
    await f.reload();
    const { store } = t!.c;
    const fast = store.profiles.list().find((p) => p.name === "Fast")!;
    const a = store.automations.list()[0]!;
    const refused = async (method: string, path: string, body?: unknown) => {
      const r = await t!.admin(method, path, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("conflict");
      return r.body.error.message as string;
    };
    expect(await refused("PATCH", `/api/profiles/${fast.id}`, { model: "opus" })).toBe(
      "Set in pifi.yaml (profiles.Fast); change it there.",
    );
    await refused("DELETE", `/api/profiles/${fast.id}`);
    await refused("PATCH", `/api/automations/${a.id}`, { enabled: false });
    await refused("DELETE", `/api/automations/${a.id}`);
    expect(
      await refused("PATCH", "/api/projects/prj_app", { delivery: { base: "main" } }),
    ).toContain("projects.me/app: delivery.base");
    await refused("PUT", "/api/settings/sessions", { keepUnreadDays: 1 });
    await refused("PUT", "/api/settings/automations", { maxConcurrent: 1 });
    const scope = store.scopes.list().find((s) => s.name === "work")!;
    await refused("PATCH", `/api/scopes/${scope.id}`, { name: "other" });
    const rule = requireService(t!.c.ctx, "policies")
      .listRules()
      .find((r) => r.name === "ask first")!;
    await refused("PATCH", `/api/policies/${rule.id}`, {
      expectedRevision: rule.revision,
      enabled: false,
    });
    // Not declared: still editable.
    expect(
      (await t!.admin("PATCH", "/api/projects/prj_app", { delivery: { ceiling: "pr" } })).status,
    ).toBe(200);
    expect(
      (await t!.admin("PUT", "/api/settings/sessions", { archiveWhenClosed: true })).status,
    ).toBe(200);
    // Running it is not editing it.
    expect((await t!.admin("POST", `/api/automations/${a.id}/run`)).status).not.toBe(409);
  });

  it("applying the same file again changes nothing", async () => {
    const f = await start(BASE);
    await f.reload();
    const { store } = t!.c;
    const before = JSON.stringify({
      a: store.automations.list(),
      p: store.projects.list(),
      s: store.scopes.list(),
      r: requireService(t!.c.ctx, "policies").listRules(),
      pr: store.profiles.list(),
    });
    await f.reload();
    await f.reload();
    expect(
      JSON.stringify({
        a: store.automations.list(),
        p: store.projects.list(),
        s: store.scopes.list(),
        r: requireService(t!.c.ctx, "policies").listRules(),
        pr: store.profiles.list(),
      }),
    ).toBe(before);
  });

  it("keeps the last good configuration when the file is broken, and says where", async () => {
    const f = await start(BASE);
    await f.reload();
    f.write(BASE.replace("keepUnreadDays: 9", "keepUnreadDays: lots"));
    const bad = await f.reload();
    expect(bad.state).toBe("error");
    expect(bad.error?.message).toBeTruthy();
    expect(bad.error?.line).toBe(4);
    expect((await t!.admin("GET", "/api/settings/sessions")).body.keepUnreadDays).toBe(9);
    // What it declared is still locked while it is broken.
    expect((await t!.admin("PUT", "/api/settings/sessions", { keepUnreadDays: 1 })).status).toBe(
      409,
    );
    // A name that is not there is a problem with the whole file: nothing of it is applied.
    f.write(
      BASE.replace("profile: Fast", "profile: Nope").replace(
        "maxConcurrent: 2",
        "maxConcurrent: 4",
      ),
    );
    const unknown = await f.reload();
    expect(unknown.state).toBe("error");
    expect(unknown.error?.message).toContain('no profile named "Nope"');
    expect(requireService(t!.c.ctx, "automationEngine").settings().maxConcurrent).toBe(2);
    f.write(BASE);
    expect((await f.reload()).state).toBe("ok");
  });

  it("removes what it no longer declares and unlocks the rest", async () => {
    const f = await start(BASE);
    await f.reload();
    const { store } = t!.c;
    f.write(`version: 1
projects:
  me/app:
    setupCommand: make
`);
    const status = await f.reload();
    expect(status.state).toBe("ok");
    expect(store.automations.list()).toEqual([]);
    expect(store.scopes.list()).toEqual([]);
    expect(store.profiles.list().map((p) => p.name)).not.toContain("Fast");
    expect(
      requireService(t!.c.ctx, "policies")
        .listRules()
        .some((r) => r.name === "ask first"),
    ).toBe(false);
    // Fields it stopped declaring keep their values and can be edited.
    const project = store.projects.require("prj_app");
    expect(project.delivery?.base).toBe("develop");
    expect(
      (await t!.admin("PATCH", "/api/projects/prj_app", { delivery: { base: "main" } })).status,
    ).toBe(200);
    expect((await t!.admin("PUT", "/api/settings/sessions", { keepUnreadDays: 3 })).status).toBe(
      200,
    );
    expect(status.managed.automations).toEqual([]);
  });

  it("takes over an automation made in the web app with the same name, once", async () => {
    const f = await start(null);
    const made = await t!.admin("POST", "/api/automations", {
      name: "workdays",
      projectId: "prj_app",
      trigger: { kind: "manual" },
      template: { title: "Old", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    expect(made.status).toBe(201);
    f.write(BASE);
    expect((await f.reload()).state).toBe("ok");
    const all = t!.c.store.automations.list();
    expect(all.map((a) => a.id)).toEqual([made.body.id]);
    expect(all[0]?.template.title).toBe("Tidy");
    // Two of them: it cannot tell which is meant.
    f.write(BASE.replace("workdays:", "twins:"));
    for (let i = 0; i < 2; i++) {
      await t!.admin("POST", "/api/automations", {
        name: "twins",
        projectId: "prj_app",
        trigger: { kind: "manual" },
        template: { title: "T", objective: "", acceptanceCriteria: [], priority: 2 },
      });
    }
    const status = await f.reload();
    expect(status.state).toBe("error");
    expect(status.error?.message).toContain('more than one automation named "twins"');
  });

  it("lets an environment variable set a setting over the file, and locks it by name", async () => {
    const f = await start(BASE, { PIFI_AUTOMATIONS_MAX_CONCURRENT: "5" });
    const status = await f.reload();
    expect(requireService(t!.c.ctx, "automationEngine").settings().maxConcurrent).toBe(5);
    expect(status.env).toEqual({ "automations.maxConcurrent": "PIFI_AUTOMATIONS_MAX_CONCURRENT" });
    const r = await t!.admin("PUT", "/api/settings/automations", { maxConcurrent: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe("Set by PIFI_AUTOMATIONS_MAX_CONCURRENT; change it there.");
  });

  it("waits for a project that is not listed yet, and applies it when it appears", async () => {
    const f = await start(
      `version: 1
projects:
  me/later:
    setupCommand: make
`,
      {},
      { retryMs: 1 },
    );
    const status = await f.reload();
    expect(status.state).toBe("ok");
    expect(status.warnings[0]).toContain("me/later");
    const { store } = t!.c;
    store.putProject({ ...store.projects.require("prj_app"), id: "prj_later", name: "me/later" });
    expect((await f.reload()).warnings).toEqual([]);
    expect(store.projects.require("prj_later").setupCommand).toBe("make");
  });

  it("applies a file that changes on disk", async () => {
    const f = await start(BASE, {}, { pollMs: 20 });
    await f.reload();
    f.write(BASE.replace("keepUnreadDays: 9", "keepUnreadDays: 4"));
    const deadline = Date.now() + 5000;
    for (;;) {
      const v = (await t!.admin("GET", "/api/settings/sessions")).body.keepUnreadDays;
      if (v === 4) break;
      if (Date.now() > deadline) throw new Error(`still ${v}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  });

  it("locks nothing without a configuration source", async () => {
    t = await startCoordinator();
    t.c.store.db
      .prepare(
        "INSERT INTO config_managed(kind, entity_id, key, fields) VALUES ('settings','sessions','settings.sessions','[\"keepUnreadDays\"]')",
      )
      .run();
    expect((await t.admin("GET", "/api/config")).body).toMatchObject({
      state: "off",
      source: null,
    });
    expect((await t.admin("PUT", "/api/settings/sessions", { keepUnreadDays: 2 })).status).toBe(
      200,
    );
  });

  it("exports what is set as a file that applies to the same state", async () => {
    const f = await start(BASE);
    await f.reload();
    const exported = (await t!.admin("GET", "/api/config/export")).body as string;
    expect(exported.startsWith("# yaml-language-server: $schema=")).toBe(true);
    const doc = parse(exported) as Record<string, any>;
    expect(doc.automations.workdays.limits.activeHours.spans[0].days).toEqual([
      "tue",
      "wed",
      "thu",
    ]);
    expect(doc.projects["me/app"].delivery.publishHours.spans[0].days).toEqual(["mon"]);
    expect(doc.profiles.Fast.model).toBe("haiku");
    const one = (
      await t!.admin(
        "GET",
        `/api/config/export?kind=profile&id=${t!.c.store.profiles.list().find((p) => p.name === "Fast")!.id}`,
      )
    ).body as string;
    expect(parse(one)).toEqual({ profiles: { Fast: expect.objectContaining({ model: "haiku" }) } });
    // The export is itself a valid configuration, and applying it changes nothing.
    const before = JSON.stringify(t!.c.store.automations.list());
    f.write(exported);
    const status = await f.reload();
    expect(status.error).toBeNull();
    expect(status.state).toBe("ok");
    expect(JSON.stringify(t!.c.store.automations.list())).toBe(before);
  });

  it("applies and exports the global landed worktree removal", async () => {
    const f = await start(BASE.replace("keepUnreadDays: 9", "removeLandedWorktrees: true"));
    const status = await f.reload();
    expect(status.error).toBeNull();
    const settings = async () => (await t!.admin("GET", "/api/settings/sessions")).body;
    expect((await settings()).removeLandedWorktrees).toBe(true);
    expect(status.managed.settings.sessions).toEqual(["removeLandedWorktrees"]);
    const doc = parse((await t!.admin("GET", "/api/config/export")).body as string) as Record<
      string,
      any
    >;
    expect(doc.settings.sessions.removeLandedWorktrees).toBe(true);
    // Its variable wins over the file.
    await t!.cleanup();
    const g = await start(BASE.replace("keepUnreadDays: 9", "removeLandedWorktrees: true"), {
      PIFI_SESSIONS_REMOVE_LANDED_WORKTREES: "false",
    });
    await g.reload();
    expect((await settings()).removeLandedWorktrees).toBe(false);
  });

  it("applies and exports the idle sleep setting", async () => {
    const f = await start(BASE.replace("keepUnreadDays: 9", "sleepIdleAfterMinutes: 15"));
    const status = await f.reload();
    expect(status.error).toBeNull();
    const settings = async () => (await t!.admin("GET", "/api/settings/sessions")).body;
    expect((await settings()).sleepIdleAfterMinutes).toBe(15);
    expect(status.managed.settings.sessions).toEqual(["sleepIdleAfterMinutes"]);
    expect(
      (await t!.admin("PUT", "/api/settings/sessions", { sleepIdleAfterMinutes: 5 })).status,
    ).toBe(409);
    const doc = parse((await t!.admin("GET", "/api/config/export")).body as string) as Record<
      string,
      any
    >;
    expect(doc.settings.sessions.sleepIdleAfterMinutes).toBe(15);
    // Its variable wins over the file.
    await t!.cleanup();
    const g = await start(BASE.replace("keepUnreadDays: 9", "sleepIdleAfterMinutes: 15"), {
      PIFI_SESSIONS_SLEEP_IDLE_AFTER_MINUTES: "0",
    });
    await g.reload();
    expect((await settings()).sleepIdleAfterMinutes).toBe(0);
  });

  it("plans what a file would change without changing anything", async () => {
    const f = await start(null);
    const plan = async (text: string) =>
      (await t!.admin("POST", "/api/config/plan", { files: [{ file: "pifi.yaml", text }] })).body;
    const { store } = t!.c;
    const before = JSON.stringify([store.profiles.list(), store.automations.list()]);
    const first = await plan(BASE);
    expect(first).toMatchObject({ ok: true, error: null });
    expect(first.changes).toEqual(
      expect.arrayContaining([
        'create profile "Fast"',
        'create automation "workdays"',
        'create scope "work"',
        'create rule "ask first"',
        "update project me/app (setupCommand, delivery.base, delivery.publishHours)",
        "update settings.sessions (keepUnreadDays)",
      ]),
    );
    expect(JSON.stringify([store.profiles.list(), store.automations.list()])).toBe(before);
    expect((await t!.admin("GET", "/api/config")).body.managed.profiles).toEqual([]);
    // Once applied, the same file plans no changes; a different one says what differs.
    f.write(BASE);
    await f.reload();
    expect((await plan(BASE)).changes).toEqual([]);
    const next = await plan(BASE.replace("model: haiku", "model: opus"));
    expect(next.changes).toEqual(['update profile "Fast" (model)']);
    expect(store.profiles.list().find((p) => p.name === "Fast")?.model).toBe("haiku");
    const removed = await plan("version: 1\n");
    expect(removed.changes).toEqual(
      expect.arrayContaining([
        "delete profile (profiles.Fast)",
        "delete automation (automations.workdays)",
      ]),
    );
    expect(store.automations.list()).toHaveLength(1);
    // A mistake is reported with its place, and nothing is written either.
    const bad = await plan(BASE.replace("profile: Fast", "profile: Nope"));
    expect(bad).toMatchObject({ ok: false, error: { path: "automations.workdays.profile" } });
    expect(bad.error.message).toContain('no profile named "Nope"');
    expect((await plan("version: 1\nbogus: 1\n")).error.line).toBe(2);
  });

  it("compares a scope's source as it reads, so a stored one without defaults is unchanged", async () => {
    const provider = new FakeRepositoryProvider(
      () => [fixtureRepository("acme", "app")],
      "github.com",
      undefined,
      { syncIssues: () => ({ login: "me", items: [], truncated: false }) },
    );
    const f = await start(null, {}, { provider });
    const catalog = requireService(t!.c.ctx, "catalog");
    await connectFixtureCatalog(catalog);
    const c = catalog.status().connections[0]!;
    f.write(`version: 1
scopes:
  gh:
    source:
      connection: ${c.kind}:${c.account}
      owner: acme
      repositories: null
`);
    expect((await f.reload()).state).toBe("ok");
    const { store } = t!.c;
    const scope = store.scopes.list().find((x) => x.name === "gh")!;
    // A source stored before a field existed has no key for it: the file leaves it at its default.
    const { follow: _follow, ...stored } = scope.source as Record<string, unknown>;
    store.putScope({ ...scope, source: stored as never });
    const plan = await t!.admin("POST", "/api/config/plan", {
      files: [{ file: "pifi.yaml", text: readFileSync(f.file, "utf8") }],
    });
    expect(plan.body.changes).toEqual([]);
  });

  it("reads a stored profile as a new one would, so one from before a field existed is unchanged", async () => {
    const f = await start("version: 1\nprofiles:\n  Old: {}\n");
    const { store } = t!.c;
    store.putProfile({
      id: "prf_old",
      name: "Old",
      provider: null,
      model: null,
      thinking: null,
      projectTrust: "ask",
      extraArgs: [],
    });
    const plan = await t!.admin("POST", "/api/config/plan", {
      files: [{ file: "pifi.yaml", text: readFileSync(f.file, "utf8") }],
    });
    expect(plan.body.changes).toEqual([]);
  });

  it("applies a settings variable without any file, and locks it by name", async () => {
    t = await startCoordinator({
      configFile: {
        path: null,
        serverHash: null,
        env: { PIFI_SESSIONS_KEEP_UNREAD_DAYS: "12" },
        pollMs: 0,
      },
    });
    expect((await t.admin("GET", "/api/settings/sessions")).body.keepUnreadDays).toBe(12);
    const status = (await t.admin("GET", "/api/config")).body;
    expect(status).toMatchObject({
      state: "ok",
      source: null,
      env: { "sessions.keepUnreadDays": "PIFI_SESSIONS_KEEP_UNREAD_DAYS" },
    });
    expect(status.managed.settings.sessions).toEqual(["keepUnreadDays"]);
    const r = await t.admin("PUT", "/api/settings/sessions", { keepUnreadDays: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe("Set by PIFI_SESSIONS_KEEP_UNREAD_DAYS; change it there.");
    expect(
      (await t.admin("PUT", "/api/settings/sessions", { archiveWhenClosed: false })).status,
    ).toBe(200);
  });

  it("says when the server settings changed and need a restart", async () => {
    const f = await start("version: 1\n", {}, { serverHash: serverHash(null) });
    expect((await f.reload()).restartNeeded).toBe(false);
    f.write("version: 1\nserver:\n  logLevel: debug\n");
    const changed = await f.reload();
    expect(changed).toMatchObject({ state: "ok", restartNeeded: true });
    // Other settings of the file do not need one.
    f.write("version: 1\nsettings:\n  sessions: { keepUnreadDays: 5 }\n");
    expect((await f.reload()).restartNeeded).toBe(false);
  });

  it("takes over a built-in profile field by field, and never deletes what it took over", async () => {
    const f = await start("version: 1\nprofiles:\n  Vanilla:\n    model: haiku\n");
    expect((await f.reload()).state).toBe("ok");
    const { store } = t!.c;
    const vanilla = () => store.profiles.list().find((p) => p.name === "Vanilla");
    expect(vanilla()).toMatchObject({ model: "haiku", resources: "vanilla" });
    const made = await t!.admin("POST", "/api/automations", {
      name: "mine",
      projectId: "prj_app",
      trigger: { kind: "manual" },
      template: { title: "T", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    f.write(`${BASE.replace("workdays:", "mine:")}profiles2: {}\n`.replace("profiles2: {}\n", ""));
    expect((await f.reload()).state).toBe("ok");
    expect(store.automations.get(made.body.id)?.template.title).toBe("Tidy");
    f.write("version: 1\n");
    expect((await f.reload()).state).toBe("ok");
    expect(vanilla()).toBeTruthy();
    expect(store.automations.get(made.body.id)).toBeTruthy();
    // What the file created itself goes with it.
    expect(store.profiles.list().some((p) => p.name === "Fast")).toBe(false);
  });

  it("does not take over a same-named automation of another kind of target", async () => {
    const f = await start(null);
    const made = await t!.admin("POST", "/api/automations", {
      name: "everywhere",
      projectId: "prj_app",
      trigger: { kind: "manual" },
      template: { title: "T", objective: "", acceptanceCriteria: [], priority: 2 },
    });
    f.write(`version: 1
automations:
  everywhere:
    target: { projects: [me/app] }
    template: { title: Wide, objective: "" }
`);
    expect((await f.reload()).state).toBe("ok");
    expect(t!.c.store.automations.get(made.body.id)?.template.title).toBe("T");
    expect(t!.c.store.automations.list()).toHaveLength(2);
  });

  it("lets Ask PiFi's settings name a profile the same file declares", async () => {
    const f = await start(`version: 1
profiles:
  Desk: {}
settings:
  askPifi:
    profile: Desk
`);
    expect((await f.reload()).state).toBe("ok");
  });

  it("never says a coordinator variable's value in a plan", async () => {
    t = await startCoordinator({
      configFile: {
        path: null,
        serverHash: null,
        env: { SECRET_TOKEN: "s3cr3t-value-123" },
        pollMs: 0,
      },
    });
    const plan = await t.admin("POST", "/api/config/plan", {
      files: [
        {
          file: "pifi.yaml",
          text: "version: 1\nautomations:\n  x:\n    project: ${SECRET_TOKEN}\n    template: { title: T }\n",
        },
      ],
    });
    expect(JSON.stringify(plan.body)).not.toContain("s3cr3t-value-123");
    expect(plan.body.error.message).toContain("${SECRET_TOKEN}");
  });

  it("writes $ as $$ in an export, so the export reads back the same", async () => {
    const f = await start(null);
    t!.c.store.putProject({
      ...t!.c.store.projects.require("prj_app"),
      setupCommand: "echo $HOME $$",
    });
    const exported = (await t!.admin("GET", "/api/config/export")).body as string;
    expect(exported).toContain("echo $$HOME $$$$");
    f.write(exported);
    expect((await f.reload()).state).toBe("ok");
    expect(t!.c.store.projects.require("prj_app").setupCommand).toBe("echo $HOME $$");
  });

  it("refuses publish hours in a time zone that does not exist", async () => {
    await start(null);
    const r = await t!.admin("PATCH", "/api/projects/prj_app", {
      delivery: {
        publishHours: { timezone: "America/Los_Angels", spans: [{ start: "09:00", end: "17:00" }] },
      },
    });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain("Unknown time zone");
  });

  it("skips hidden and dangling files in a configuration folder", async () => {
    const f = await start(BASE);
    const dir = join(f.file, "..");
    symlinkSync(join(dir, "missing.yaml"), join(dir, ".#pifi.yaml"));
    symlinkSync(join(dir, "gone.yaml"), join(dir, "broken.yaml"));
    expect((await f.reload()).state).toBe("ok");
  });

  it("keeps what an earlier file declared when only settings variables remain", async () => {
    const f = await start(BASE);
    await f.reload();
    const { store } = t!.c;
    const before = store.automations.list().length;
    const dir = t!.dir;
    await t!.stop();
    t = await startCoordinator({
      dir,
      configFile: {
        path: null,
        serverHash: null,
        env: { PIFI_SESSIONS_KEEP_UNREAD_DAYS: "3" },
        pollMs: 0,
      },
    });
    expect(t.c.store.automations.list()).toHaveLength(before);
    void f;
  });
});
