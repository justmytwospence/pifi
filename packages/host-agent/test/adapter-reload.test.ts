// @module-tag slow
// biome-ignore-all lint/complexity/useLiteralKeys: Exercise private supervisor wiring without bypassing reload guards.
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdapterRegistry, type ServerAdapter } from "@pifi/adapter-sdk";
import type { ManagedSession } from "@pifi/pi-runtime";
import { when } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterCatalog } from "../src/adapters.js";
import type { AgentBroker } from "../src/agent-broker.js";
import { HostDb } from "../src/db/index.js";
import type { CoordinatorLink } from "../src/link.js";
import { silentLogger } from "../src/logger.js";
import { type HostSessionRecord, SessionSupervisor } from "../src/supervisor.js";
import { type HostHarness, mockProfile, startCommand, startHarness, waitFor } from "./helpers.js";

let h: HostHarness | undefined;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await h?.dispose();
  h = undefined;
  delete (globalThis as any).__adapterGate;
});

function fixture(version: string) {
  const dir = join(h!.stateDir, "owner-adapters", "reload-fixture");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "pifi-adapter.json"),
    JSON.stringify({
      id: "reload-fixture",
      version: "1.0.0",
      protocolVersion: 1,
      target: { extension: "fixture", versionRange: "*", testedVersions: [] },
      server: "server.mjs",
      webRenderer: null,
      capabilities: ["panels", "state"],
    }),
  );
  writeFileSync(
    join(dir, "server.mjs"),
    `export default {
    onRestore(ctx) { ctx.setPanel('version', {t:'text', text:'${version}'}); },
    onToolStart(e, ctx) { if (e.name === 'fixture_status') ctx.setPanel('historic', {t:'text', text:'tool'}); },
    onEntry(_e, ctx) { ctx.setPanel('replayed', {t:'text', text:'entry'}); },
    onAction: async (id) => { if (id === 'wait') await globalThis.__adapterGate; },
  };`,
  );
}

async function start(id = "ses_reload") {
  await h!.coord.ok(startCommand(id, h!.pi!.cwd));
  await waitFor(
    () =>
      !!h!.agent.supervisor.sessionAdapters(id).generation &&
      h!.agent.supervisor.sessionAdapters(id).reloadable,
    30000,
    "adapter startup",
  );
  return h!.agent.supervisor;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Real reload, registry, restore and event lanes; only Pi and catalog discovery are in memory. */
async function reloadRace(candidateServer: Partial<ServerAdapter> = {}, withConnector = false) {
  const db = new HostDb(":memory:");
  db.migrate();
  const now = new Date().toISOString();
  const rec: HostSessionRecord = {
    id: "ses_race",
    title: "Reload race",
    subtitle: null,
    cwd: "/fixture",
    projectId: null,
    workspaceId: null,
    runId: null,
    taskId: null,
    dispatchKey: null,
    // Skip filesystem discovery, not readiness checks. The fake catalog supplies its registries.
    profile: { ...mockProfile, resources: "vanilla" },
    nativeHandle: { sessionId: "native", sessionFile: "/fixture/native.jsonl" },
    runtime: "idle",
    runtimeDetail: null,
    controlRevision: 1,
    controlMode: "human",
    origin: "human",
    readOnly: false,
    provenance: "created",
    nextOrder: 0,
    queue: { steering: [], followUp: [] },
    stats: null,
    lastAssistantText: null,
    lastActivityAt: now,
    createdAt: now,
  };
  db.run("INSERT INTO sessions (id, json) VALUES (?, ?)", [rec.id, JSON.stringify(rec)]);
  const gate = deferred();
  const restoring = deferred();
  const registry = (server: ServerAdapter) => {
    const result = new AdapterRegistry();
    result.setAdapters([
      {
        manifest: {
          id: "race-fixture",
          version: "1.0.0",
          protocolVersion: 1,
          target: { extension: "fixture", versionRange: "*", testedVersions: [] },
          server: "server.mjs",
          webRenderer: null,
          capabilities: ["panels", "state"],
        },
        tier: "owner",
        dir: null,
        manifestPath: null,
        webRendererPath: null,
        server,
      },
    ]);
    return result;
  };
  const old = {
    registry: registry({
      onRestore(ctx) {
        ctx.setPanel("version", { t: "text", text: "old" });
      },
      onAction() {},
    }),
    commit: vi.fn(),
    dispose: vi.fn(),
  };
  const candidate = {
    registry: registry({
      ...candidateServer,
      async onRestore(ctx) {
        ctx.setPanel("version", { t: "text", text: "candidate" });
        ctx.state.set("candidate", "uncommitted");
        restoring.resolve();
        await gate.promise;
      },
    }),
    commit: vi.fn(),
    dispose: vi.fn(),
  };
  const catalog = {
    prepareSession: vi.fn().mockResolvedValueOnce(old).mockResolvedValue(candidate),
    sessionInfo: () => [],
    sessionDiagnostics: () => [],
    info: () => [],
    renderers: () => ({}),
    releaseSession() {},
  };
  let binding: { runtimeId: string; nativeSessionId: string; bindingId: string } | null = null;
  let bindingSeq = 0;
  const broker = {
    attach: () => ({
      async hello(hello: { runtimeId: string; nativeSessionId: string }) {
        binding = { ...hello, bindingId: `binding-${++bindingSeq}` };
      },
      lost: () => {
        binding = null;
      },
      close: () => {},
      snapshot: () => ({ configuration: binding }),
    }),
  } as unknown as AgentBroker;
  const sup = new SessionSupervisor({
    db,
    ...(withConnector ? { broker } : {}),
    link: { emit: vi.fn(), negotiatedFeatures: new Set() } as unknown as CoordinatorLink,
    hostId: "hst_race",
    catalog: catalog as unknown as AdapterCatalog,
    log: silentLogger(),
    pi: () => ({ compatible: true, reason: null, version: "1.5.2" }),
  });
  const ms = Object.assign(new EventEmitter(), {
    isAlive: true,
    runtime: "idle",
    transport: "terminal",
    terminalSocket: "/fixture/holder.sock",
    compacting: false,
    remoteDialogs: false,
    pendingDialogs: 0,
    hasEditorDraft: false,
    nativeHandle: rec.nativeHandle,
    queue: { steering: [], followUp: [] },
    connectorStale: false,
    connectorUpdate: { reportedFingerprint: "old", targetFingerprint: "target", safeReload: false },
    reload: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    reloadIfSafe: vi.fn<ManagedSession["reloadIfSafe"]>().mockResolvedValue("deferred"),
    detach: vi.fn(),
    allocOrder: (nextOrder: number) => nextOrder,
    bridgeFeatures: {
      runtimeId: "runtime-old",
      nativeSessionId: "native",
      capabilities: { resourceSnapshot: true, ...(withConnector ? { freshReload: true } : {}) },
    },
    resources: vi.fn<ManagedSession["resources"]>(async () => ({
      cwd: rec.cwd,
      projectTrusted: true,
      reportedExtensionPaths: [],
      hasEditorDraft: ms.hasEditorDraft,
      pendingDialogs: ms.pendingDialogs,
      runtimeId: binding?.runtimeId ?? ms.bridgeFeatures.runtimeId,
      nativeSessionId: binding?.nativeSessionId ?? ms.bridgeFeatures.nativeSessionId,
      bindingId: binding?.bindingId ?? "unbound",
    })),
  });
  const live = sup["newLive"](sup.record(rec.id)!);
  live.ms = ms as unknown as ManagedSession;
  // This fixture models an already-started runtime, not cold-start initialization.
  live.markStartReady();
  sup["live"].set(rec.id, live);
  sup["wire"](live, live.ms);
  ms.emit("bridge_features", ms.bridgeFeatures);
  cleanups.push(async () => {
    gate.resolve();
    await live.chain;
    sup["teardown"](live);
    db.close();
  });
  await sup["openAdapters"](live, rec.cwd);
  const original = {
    adapters: live.adapters,
    registry: live.registry,
    generation: live.rec.adapterGeneration,
    panels: sup.panels(rec.id),
  };
  const oldClose = vi.spyOn(live.adapters!, "close");
  const assertUnchanged = () => {
    expect(candidate.commit).not.toHaveBeenCalled();
    expect(candidate.dispose).toHaveBeenCalledOnce();
    expect(oldClose).not.toHaveBeenCalled();
    expect(live.adapters).toBe(original.adapters);
    expect(live.registry).toBe(original.registry);
    expect(sup.record(rec.id)?.adapterGeneration).toBe(original.generation);
    expect(sup.panels(rec.id)).toEqual(original.panels);
    expect(db.get("SELECT * FROM adapter_state WHERE session_id = ?", [rec.id])).toBeUndefined();
  };
  return { sup, ms, live, gate, restoring, candidate, catalog, assertUnchanged };
}

async function automaticReloadRace() {
  vi.useFakeTimers();
  const f = await reloadRace({}, true);
  return {
    ...f,
    session: () => f.sup.toSession(f.live.rec),
    announceStale() {
      f.ms.connectorStale = true;
      f.ms.connectorUpdate.safeReload = true;
      f.ms.emit("connector");
    },
    replaceRuntime(updated: boolean) {
      if (updated) {
        f.ms.connectorStale = false;
        f.ms.connectorUpdate.reportedFingerprint = "target";
      }
      // The capability event can arrive before the agent hello.
      f.ms.emit("connector");
      f.ms.bridgeFeatures = { ...f.ms.bridgeFeatures, runtimeId: "runtime-new" };
      f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    },
  };
}

const tickUpdate = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);

describe("automatic connector reload races", () => {
  it("keeps a raw safe hello pending before resource hello and binding settlement", async () => {
    const f = await automaticReloadRace();
    const hello = f.ms.bridgeFeatures;
    Object.assign(f.ms, { bridgeFeatures: null });
    f.ms.emit("bridge_lost");
    f.announceStale();
    expect(f.session()).toMatchObject({ connectorStale: true, connectorUpdatePending: true });
    await tickUpdate(28_000);
    expect(f.ms.resources).not.toHaveBeenCalled();
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    f.ms.bridgeFeatures = hello;
    f.ms.emit("bridge_features", hello);
    await tickUpdate();
    expect(f.ms.reloadIfSafe).toHaveBeenCalledExactlyOnceWith({
      runtimeId: "runtime-old",
      nativeSessionId: "native",
      bindingId: "binding-2",
      targetFingerprint: "target",
    });
  });

  it("holds on adapter work, catches a native dialog during inspection, and defers on drafts", async () => {
    const f = await automaticReloadRace();
    const tools = vi.spyOn(f.live.adapters!, "activeToolCalls").mockReturnValue(["tool"]);
    const answers = vi.spyOn(f.live.adapters!, "queuedAnswers").mockReturnValue({ answer: 1 });
    f.announceStale();
    await tickUpdate();
    expect(f.ms.resources).not.toHaveBeenCalled();
    tools.mockReturnValue([]);
    await tickUpdate();
    expect(f.ms.resources).not.toHaveBeenCalled();
    answers.mockReturnValue({});

    const inspection = Promise.withResolvers<Awaited<ReturnType<ManagedSession["resources"]>>>();
    const snapshot = await f.ms.resources();
    f.ms.resources.mockReturnValueOnce(inspection.promise);
    await tickUpdate();
    f.ms.emit("bridge", { type: "ui_prompt_start", kind: "custom", title: "Native question" });
    inspection.resolve(snapshot);
    await tickUpdate();
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    f.ms.emit("bridge", { type: "ui_prompt_end", kind: "custom", title: "Native question" });
    await f.live.chain;
    f.ms.hasEditorDraft = true;
    await tickUpdate();
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    f.ms.hasEditorDraft = false;
    f.ms.pendingDialogs = 1;
    await tickUpdate();
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    f.ms.pendingDialogs = 0;
    await tickUpdate();
    expect(f.ms.reloadIfSafe).toHaveBeenCalledOnce();
  });

  it("re-inspects a replaced binding even when the runtime ID has not changed", async () => {
    const f = await automaticReloadRace();
    const inspection = Promise.withResolvers<Awaited<ReturnType<ManagedSession["resources"]>>>();
    const snapshot = await f.ms.resources();
    f.ms.resources.mockReturnValueOnce(inspection.promise);
    f.announceStale();
    await tickUpdate();
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    inspection.resolve(snapshot);
    await tickUpdate(1_999);
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    await tickUpdate(1);
    expect(f.ms.reloadIfSafe).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ bindingId: "binding-2" }),
    );
  });

  it("does not send after manual reload wins during resource inspection", async () => {
    const f = await automaticReloadRace();
    f.gate.resolve();
    const inspection = Promise.withResolvers<Awaited<ReturnType<ManagedSession["resources"]>>>();
    const snapshot = await f.ms.resources();
    f.ms.resources.mockReturnValueOnce(inspection.promise);
    f.ms.reload.mockImplementationOnce(async () => f.replaceRuntime(true));
    f.announceStale();
    await tickUpdate();
    await f.sup.reload(f.live.rec.id);
    inspection.resolve(snapshot);
    await tickUpdate(60_000);
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    expect(f.session()).toMatchObject({ connectorStale: false, connectorUpdatePending: false });
    expect(f.candidate.commit).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "refreshes adapters once after a replacement (current: %s)",
    async (updated) => {
      const f = await automaticReloadRace();
      f.gate.resolve();
      f.ms.reloadIfSafe.mockImplementationOnce(async () => {
        expect(f.live.adapterMaintenance).toBe(true);
        f.replaceRuntime(updated);
        expect(f.live.adapterRefreshPending).toBe("runtime-new");
        expect(f.catalog.prepareSession).toHaveBeenCalledOnce();
        if (!updated) throw new Error("replacement still reports stale connector");
        return "updated";
      });
      f.announceStale();
      await tickUpdate(60_000);
      await f.live.chain;
      expect(f.ms.reloadIfSafe).toHaveBeenCalledOnce();
      expect(f.candidate.commit).toHaveBeenCalledOnce();
      expect(f.live.adapterRefreshPending).toBeNull();
      expect(f.live.adapterMaintenance).toBe(false);
      expect(f.session()).toMatchObject({
        connectorStale: !updated,
        connectorUpdatePending: false,
        piRefresh: "reload",
      });
    },
  );

  it("uses the existing adapter diagnostic if refresh fails, without another native reload", async () => {
    const f = await automaticReloadRace();
    f.catalog.prepareSession.mockRejectedValueOnce(new Error("adapter refresh failed"));
    f.ms.reloadIfSafe.mockImplementationOnce(async () => {
      f.replaceRuntime(true);
      return "updated";
    });
    f.announceStale();
    await tickUpdate(60_000);
    await f.live.chain;
    expect(f.ms.reloadIfSafe).toHaveBeenCalledOnce();
    expect(f.catalog.prepareSession).toHaveBeenCalledTimes(2);
    expect(f.sup.sessionAdapters(f.live.rec.id).diagnostics).toContainEqual(
      expect.objectContaining({
        level: "warning",
        message: "Adapters could not refresh after Pi reload: adapter refresh failed",
      }),
    );
    expect(f.session().connectorUpdatePending).toBe(false);
  });

  it("does not send an inspected update after host shutdown detaches the terminal", async () => {
    const f = await automaticReloadRace();
    const inspection = Promise.withResolvers<Awaited<ReturnType<ManagedSession["resources"]>>>();
    const snapshot = await f.ms.resources();
    f.ms.resources.mockReturnValueOnce(inspection.promise);
    f.announceStale();
    await tickUpdate();
    await f.sup.stopAll();
    inspection.resolve(snapshot);
    await tickUpdate(60_000);
    expect(f.ms.detach).toHaveBeenCalledOnce();
    expect(f.ms.reloadIfSafe).not.toHaveBeenCalled();
    expect(f.session().connectorUpdatePending).toBe(false);
  });
});

describe("session adapter reload races", () => {
  it("does not authorize another workspace's project resources", async () => {
    const f = await reloadRace();
    const originalAdapters = f.live.adapters;
    const originalGeneration = f.live.rec.adapterGeneration;
    f.live.rec.profile = { ...f.live.rec.profile, resources: "all" };
    f.ms.resources.mockResolvedValue({
      cwd: "/another-workspace",
      projectTrusted: true,
      reportedExtensionPaths: [],
      hasEditorDraft: false,
      pendingDialogs: 0,
      runtimeId: "runtime-old",
      nativeSessionId: "native",
      bindingId: "unbound",
    });
    await expect(f.sup.reloadAdapters("ses_race")).rejects.toThrow(
      "Could not refresh Pi resources",
    );
    expect(f.catalog.prepareSession).toHaveBeenCalledTimes(1);
    expect(f.candidate.commit).not.toHaveBeenCalled();
    expect(f.candidate.dispose).not.toHaveBeenCalled();
    expect(f.live.adapters).toBe(originalAdapters);
    expect(f.live.rec.adapterGeneration).toBe(originalGeneration);
  });

  it("reopens adapters opened without resources when the bridge reports late", async () => {
    const f = await reloadRace();
    f.gate.resolve();
    // As after the inspection deadline passed with no hello (an enrolled Pi reattached).
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", {
      ...f.ms.bridgeFeatures,
      capabilities: { resourceSnapshot: false },
    });
    expect(f.live.adapterRefreshPending).toBeNull();
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    expect(f.live.adapterRefreshPending).toBe("runtime-old");
    await waitFor(() => f.catalog.prepareSession.mock.calls.length === 2, 5000, "refresh");
    await waitFor(() => f.live.adapterRefreshPending === null, 5000, "refresh settles");
    expect(f.live.adaptersWithoutResources).toBe(false);
    expect(f.candidate.commit).toHaveBeenCalledOnce();
  });

  it("loads adapters mid-turn when the first load missed Pi's resources", async () => {
    const f = await reloadRace();
    f.gate.resolve();
    f.ms.runtime = "running";
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    await waitFor(() => f.catalog.prepareSession.mock.calls.length === 2, 5000, "refresh");
    await waitFor(() => f.live.adapterRefreshPending === null, 5000, "refresh settles");
    expect(f.live.adaptersWithoutResources).toBe(false);
    expect(f.candidate.commit).toHaveBeenCalledOnce();
  });

  it("still waits for a pending dialog on a mid-turn first load", async () => {
    const f = await reloadRace();
    f.gate.resolve();
    f.ms.runtime = "running";
    f.ms.pendingDialogs = 1;
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    await new Promise((r) => setTimeout(r, 100));
    expect(f.candidate.commit).not.toHaveBeenCalled();
    expect(f.live.adapterRefreshPending).toBe("runtime-old");
  });

  it("hands statuses sent before the load to the adapter that claims them", async () => {
    const f = await reloadRace({ onStatus: (key) => key === "claimed" });
    f.gate.resolve();
    f.live.statuses.set("claimed", "a");
    f.live.statuses.set("other", "b");
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    await waitFor(() => f.candidate.commit.mock.calls.length === 1, 5000, "refresh");
    await waitFor(() => !f.live.statuses.has("claimed"), 5000, "status replayed");
    expect([...f.live.statuses.keys()]).toEqual(["other"]);
  });

  it("replays plugin state to the adapter that loads after it was published", async () => {
    const onPluginState = vi.fn();
    const f = await reloadRace({ onPluginState });
    f.gate.resolve();
    f.ms.emit("plugin_state", { key: "tool-gate", value: { mode: "plan" } });
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    await waitFor(() => f.candidate.commit.mock.calls.length === 1, 5000, "refresh");
    await waitFor(() => onPluginState.mock.calls.length > 0, 5000, "state replayed");
    expect(onPluginState.mock.calls[0]!.slice(0, 2)).toEqual(["tool-gate", { mode: "plan" }]);
    f.ms.emit("plugin_state", { key: "tool-gate", value: undefined });
    expect(f.live.pluginState.has("tool-gate")).toBe(false);
  });

  it("runs an action's collected commands and reports what they notified", async () => {
    const f = await reloadRace({
      onAction(id, _payload, ctx) {
        if (id === "go") {
          ctx.runCommand("/mode plan");
          return { message: "Workflow: plan", tone: "info" };
        }
      },
    });
    f.gate.resolve();
    f.live.adaptersWithoutResources = true;
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    await waitFor(() => f.candidate.commit.mock.calls.length === 1, 5000, "refresh");
    const gen = f.sup.record("ses_race")!.adapterGeneration;
    const prompt = vi.fn(async () => {
      f.ms.emit("ui_request", { method: "notify", notifyType: "error", message: "boom" });
    });
    Object.assign(f.ms, { prompt });
    const result = await f.sup.adapterAction("ses_race", "race-fixture", "go", {}, gen);
    expect(prompt).toHaveBeenCalledWith("/mode plan", [], "prompt");
    expect(result).toEqual({ ok: true, outcome: { tone: "error", message: "boom" } });
    prompt.mockImplementation(async () => {});
    expect(await f.sup.adapterAction("ses_race", "race-fixture", "go", {}, gen)).toEqual({
      ok: true,
      outcome: { message: "Workflow: plan", tone: "info" },
    });
  });

  it("runs a built-in MCP action, and refuses a generic adapter action", async () => {
    const f = await reloadRace();
    f.gate.resolve();
    const prompt = vi.fn(async () => {
      f.ms.emit("ui_request", {
        method: "notify",
        notifyType: "info",
        message: 'Reconnected to MCP server "docs" (connected · 3 tools).',
      });
    });
    Object.assign(f.ms, { prompt });
    const result = await f.sup.mcpAction("ses_race", "docs", "reconnect");
    expect(prompt).toHaveBeenCalledWith("/mcp reconnect docs", [], "prompt");
    expect(result).toMatchObject({ ok: true, outcome: { tone: "success" } });

    // A terminal Pi resolves the prompt first and notifies afterwards: wait for the notify.
    const late = 'MCP server "docs" requires sign-in. Run /mcp to sign in.';
    prompt.mockImplementation(async () => {
      setTimeout(
        () => f.ms.emit("ui_request", { method: "notify", notifyType: "error", message: late }),
        20,
      );
    });
    const failed = await f.sup.mcpAction("ses_race", "docs", "reconnect");
    expect(failed).toEqual({ ok: true, outcome: { tone: "error", message: late } });
    expect(f.live.mcpNotes.get("docs")).toBe("Needs sign-in");
    // The fixture is a terminal session: signing in happens in the terminal.
    await expect(f.sup.mcpAction("ses_race", "docs", "login")).rejects.toThrow(
      "Sign in from the terminal",
    );
    await expect(
      f.sup.adapterAction("ses_race", "generic", "mcp.reconnect:docs", null),
    ).rejects.toThrow();
  });

  it("rejects a runtime replacement during restore without consuming its newer refresh marker", async () => {
    const f = await reloadRace();
    f.live.adapterRefreshPending = "runtime-old";
    const reload = f.sup.reloadAdapters("ses_race");
    const rejection = expect(reload).rejects.toThrow(
      "Pi changed while loading adapters; its current views are unchanged.",
    );
    await f.restoring.promise;
    // The newer Pi is busy, so the real scheduler must leave its refresh pending until idle.
    f.ms.runtime = "running";
    f.ms.emit("runtime", { runtime: "running", detail: null });
    f.ms.bridgeFeatures = { ...f.ms.bridgeFeatures, runtimeId: "runtime-new" };
    f.ms.emit("bridge_features", f.ms.bridgeFeatures);
    expect(f.live.adapterRefreshPending).toBe("runtime-new");
    f.gate.resolve();
    await rejection;
    f.assertUnchanged();
    expect(f.live.adapterRefreshPending).toBe("runtime-new");
    expect(f.catalog.prepareSession).toHaveBeenCalledTimes(2);
    expect(f.live.adapterMaintenance).toBe(false);
  });

  it.each([
    { label: "native prompt queued behind maintenance", emitPrompt: true, pendingDialogs: 0 },
    { label: "final resource snapshot", emitPrompt: false, pendingDialogs: 1 },
    { label: "queued native prompt and final snapshot", emitPrompt: true, pendingDialogs: 1 },
  ])(
    "rejects a dialog appearing during restore: $label",
    async ({ emitPrompt, pendingDialogs }) => {
      const f = await reloadRace();
      const reload = f.sup.reloadAdapters("ses_race");
      const rejection = expect(reload).rejects.toThrow(
        "Wait for Pi to finish and answer pending questions before reloading adapters.",
      );
      await f.restoring.promise;
      expect(f.ms.resources).not.toHaveBeenCalled();
      if (emitPrompt) {
        f.ms.emit("bridge", { type: "ui_prompt_start", kind: "custom", title: "Native question" });
        // onBridge is still queued behind restore, but readiness must change synchronously.
        expect(f.live.nativeDialogOpen).toBe(true);
        expect(f.live.terminalPrompt).toBeNull();
        expect(f.sup.pendingInteractions("ses_race")).toEqual([]);
      }
      f.ms.pendingDialogs = pendingDialogs;
      f.gate.resolve();
      await rejection;
      expect(f.ms.resources).toHaveBeenCalledOnce();
      expect(await f.ms.resources.mock.results[0]!.value).toMatchObject({ pendingDialogs });
      f.assertUnchanged();
      await f.live.chain;
      if (emitPrompt) {
        expect(f.live.terminalPrompt).not.toBeNull();
        expect(f.sup.interaction(f.live.terminalPrompt!)).toMatchObject({
          state: "unsupported",
          title: "Waiting in the terminal",
          presentation: {
            t: "section",
            children: expect.arrayContaining([
              {
                t: "text",
                text: "This dialog can only be answered in the terminal where Pi is running.",
              },
            ]),
          },
        });
      }
    },
  );

  it("clears a terminal prompt that started before a host-agent restart and ended after it", async () => {
    const f = await reloadRace();
    f.ms.emit("bridge", { type: "ui_prompt_start", kind: "custom", title: null });
    await f.live.chain;
    const id = f.live.terminalPrompt!;
    expect(f.sup.interaction(id)).toMatchObject({ state: "unsupported", resolution: null });
    // A reattached host agent starts with no prompt id in memory.
    f.live.terminalPrompt = null;
    f.ms.emit("bridge", { type: "ui_prompt_start", kind: "custom", title: null });
    await f.live.chain;
    expect(f.live.terminalPrompt).toBe(id);
    f.live.terminalPrompt = null;
    f.ms.emit("bridge", { type: "ui_prompt_end", kind: "custom", title: null });
    await f.live.chain;
    expect(f.sup.interaction(id)).toMatchObject({
      resolution: { by: "terminal", summary: "Answered in the terminal" },
    });
    const open = f.sup["db"].all(
      "SELECT id FROM interactions WHERE session_id = ? AND json_extract(json, '$.resolution') IS NULL",
      ["ses_race"],
    );
    expect(open).toEqual([]);
  });
});

describe("session adapter reload", () => {
  it("reloads edited entry without replacing Pi, restores without replay, and fences old actions", async () => {
    h = await startHarness({
      script: [
        {
          when: when.userSays("status"),
          reply: { toolCalls: [{ name: "fixture_status", arguments: {} }] },
        },
        { when: when.toolResult(), reply: { text: "done" } },
      ],
    });
    fixture("one");
    const sup = await start();
    await h.coord.ok({
      type: "session.prompt",
      sessionId: "ses_reload",
      text: "status",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    await h.coord.waitUntil(
      () =>
        h!.coord
          .eventsOf("session.updated", "ses_reload")
          .some((e) => (e.data as any).settled != null),
      30000,
      "historic tool settled",
    );
    const historic = sup.panels("ses_reload").find((p) => p.slot === "historic");
    expect(historic).toBeDefined();
    (sup as any).setPanel("ses_reload", { ...historic, node: null });
    await waitFor(() => sup.sessionAdapters("ses_reload").reloadable);
    const before = sup.record("ses_reload")!;
    const native = before.nativeHandle;
    const initial = sup.sessionAdapters("ses_reload");
    expect(initial.generation).toBeTruthy();
    expect(sup.panels("ses_reload")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slot: "version", node: { t: "text", text: "one" } }),
      ]),
    );
    await expect(sup.adapterAction("ses_reload", "reload-fixture", "ok", {})).resolves.toEqual({
      ok: true,
    });
    fixture("two");
    const result = await sup.reloadAdapters("ses_reload");
    expect(result.generation).not.toBe(initial.generation);
    expect(sup.record("ses_reload")!.nativeHandle).toEqual(native);
    expect(sup.sessionAdapters("ses_reload").runtimeId).toBe(initial.runtimeId);
    expect(sup.panels("ses_reload")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slot: "version",
          node: { t: "text", text: "two" },
          adapterGeneration: result.generation,
        }),
      ]),
    );
    expect(sup.panels("ses_reload").some((p) => p.slot === "historic")).toBe(false);
    await expect(
      sup.adapterAction("ses_reload", "reload-fixture", "ok", {}, initial.generation!),
    ).rejects.toThrow(/changed/i);
    await expect(sup.adapterAction("ses_reload", "reload-fixture", "ok", {})).rejects.toThrow(
      /reload/i,
    );
    await expect(
      sup.adapterAction("ses_reload", "reload-fixture", "ok", {}, result.generation),
    ).resolves.toEqual({ ok: true });
    await h.agent.stop();
    const restarted = await h.restartAgent();
    expect(restarted.supervisor.sessionAdapters("ses_reload").generation).toBe(result.generation);
    expect(restarted.supervisor.record("ses_reload")?.requiresAdapterGeneration).toBe(true);
  }, 60000);

  it("keeps an unrepublished actionable panel fenced to its original generation", async () => {
    h = await startHarness();
    fixture("one");
    const entry = join(h.stateDir, "owner-adapters", "reload-fixture", "server.mjs");
    writeFileSync(
      entry,
      `export default {
        onRestore(ctx) { ctx.setPanel('legacy', {t:'actions', actions:[{id:'removed', label:'Old action'}]}); },
        onAction() {},
      };`,
    );
    const sup = await start();
    const oldPanel = sup.panels("ses_reload").find((p) => p.slot === "legacy")!;
    const oldGeneration = sup.sessionAdapters("ses_reload").generation!;
    expect(oldPanel).toMatchObject({
      adapterGeneration: oldGeneration,
      node: { t: "actions", actions: [{ id: "removed", label: "Old action" }] },
    });
    writeFileSync(
      entry,
      `export default {
        onRestore() {},
        onAction() { throw Error('removed action reached the replacement'); },
      };`,
    );
    const result = await sup.reloadAdapters("ses_reload");
    expect(result.generation).not.toBe(oldGeneration);
    expect(sup.sessionAdapters("ses_reload").adapters).toContainEqual(
      expect.objectContaining({ id: "reload-fixture", runtimeStatus: "active" }),
    );
    const retained = sup.panels("ses_reload").find((p) => p.slot === "legacy")!;
    expect(retained).toEqual(oldPanel);
    expect(retained.adapterGeneration).not.toBe(result.generation);
    await expect(
      sup.adapterAction("ses_reload", "reload-fixture", "removed", {}, retained.adapterGeneration),
    ).rejects.toThrow("This extension view changed. Reopen it before trying again.");
  }, 60000);

  it("allows reload after resolving a terminal-only interaction whose state stays unsupported", async () => {
    h = await startHarness({
      script: [
        {
          when: when.userSays("custom"),
          reply: { toolCalls: [{ name: "fixture_custom", arguments: {} }] },
        },
        { when: when.toolResult(), reply: { text: "done" } },
      ],
    });
    fixture("one");
    const sup = await start();
    await h.coord.ok({
      type: "session.prompt",
      sessionId: "ses_reload",
      text: "custom",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    const event = await h.coord.waitEvent(
      (e) => e.type === "interaction.updated" && e.data.state === "unsupported",
      30000,
      "terminal-only interaction",
    );
    if (event.type !== "interaction.updated") throw new Error("Expected interaction.updated");
    await h.coord.waitUntil(
      () =>
        h!.coord
          .eventsOf("session.updated", "ses_reload")
          .some((e) => (e.data as any).settled != null),
      30000,
      "custom tool settled",
    );
    expect(event.data.resolution).toBeNull();
    expect(sup.sessionAdapters("ses_reload").reloadable).toBe(false);
    await expect(sup.reloadAdapters("ses_reload")).rejects.toThrow(/wait/i);
    const answer = await h.coord.ok({
      type: "session.answer",
      sessionId: "ses_reload",
      interactionId: event.data.id,
      revision: event.data.revision,
      response: { kind: "action", actionId: "message" },
      deviceId: "dev_reload",
    });
    expect(answer).toMatchObject({
      status: "answered",
      interaction: { state: "unsupported", resolution: { by: "dev_reload" } },
    });
    expect(sup.sessionAdapters("ses_reload").reloadable).toBe(true);
    const generation = sup.sessionAdapters("ses_reload").generation;
    await expect(sup.reloadAdapters("ses_reload")).resolves.toMatchObject({ ok: true });
    expect(sup.sessionAdapters("ses_reload").generation).not.toBe(generation);
  }, 60000);

  it("blocks reload while an adapter action is active, and retains current context on candidate failure", async () => {
    h = await startHarness();
    fixture("one");
    const sup = await start();
    let release!: () => void;
    (globalThis as any).__adapterGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const action = sup.adapterAction("ses_reload", "reload-fixture", "wait", {});
    await waitFor(() => !sup.sessionAdapters("ses_reload").reloadable);
    await expect(sup.reloadAdapters("ses_reload")).rejects.toThrow(/wait/i);
    release();
    await action;
    const generation = sup.sessionAdapters("ses_reload").generation;
    const catalog = (sup as any).opts.catalog;
    const spy = vi
      .spyOn(catalog, "prepareSession")
      .mockRejectedValueOnce(new Error("candidate infrastructure failure"));
    await expect(sup.reloadAdapters("ses_reload")).rejects.toThrow(
      "candidate infrastructure failure",
    );
    expect(sup.sessionAdapters("ses_reload").generation).toBe(generation);
    await expect(
      sup.adapterAction("ses_reload", "reload-fixture", "ok", {}, generation!),
    ).resolves.toEqual({ ok: true });
    expect(sup.panels("ses_reload")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slot: "version", node: { t: "text", text: "one" } }),
      ]),
    );
    spy.mockRestore();
  }, 60000);

  it("rejects a read-only session", async () => {
    h = await startHarness();
    fixture("one");
    const sup = await start("ses_readonly");
    (sup as any).live.get("ses_readonly").rec.readOnly = true;
    expect(sup.sessionAdapters("ses_readonly")).toMatchObject({
      reloadable: false,
      blockedReason: expect.stringMatching(/read.only/i),
    });
    await expect(sup.reloadAdapters("ses_readonly")).rejects.toThrow(/read.only/i);
  }, 60000);

  it("rejects reload while Pi is running a tool", async () => {
    h = await startHarness({
      script: [
        {
          when: when.userSays("slow"),
          reply: { toolCalls: [{ name: "fixture_slow", arguments: { ms: 10000 } }] },
        },
      ],
    });
    fixture("one");
    const sup = await start();
    await h.coord.ok({
      type: "session.prompt",
      sessionId: "ses_reload",
      text: "slow",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    await waitFor(() => sup.record("ses_reload")?.runtime === "running", 30000, "running Pi");
    expect(sup.sessionAdapters("ses_reload").reloadable).toBe(false);
    await expect(sup.reloadAdapters("ses_reload")).rejects.toThrow(/wait/i);
    await h.coord.ok({ type: "session.abort", sessionId: "ses_reload", clearQueue: true });
  }, 60000);

  it("rejects reload during a real pending Pi question", async () => {
    h = await startHarness({
      script: [
        {
          when: when.userSays("pick"),
          reply: { toolCalls: [{ name: "fixture_select", arguments: {} }] },
        },
      ],
    });
    fixture("one");
    const sup = await start();
    await h.coord.ok({
      type: "session.prompt",
      sessionId: "ses_reload",
      text: "pick",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    await h.coord.waitUntil(
      () =>
        h!.coord
          .eventsOf("interaction.updated", "ses_reload")
          .some((e) => (e.data as any).state === "pending"),
      30000,
      "pending question",
    );
    expect(sup.sessionAdapters("ses_reload").reloadable).toBe(false);
    await expect(sup.reloadAdapters("ses_reload")).rejects.toThrow(/wait/i);
  }, 60000);
});

describe("adapter log nodes", () => {
  const withLog = async (path: string) => {
    const f = await reloadRace();
    f.gate.resolve();
    vi.spyOn(f.sup, "panels").mockReturnValue([
      {
        sessionId: "ses_race",
        adapterId: "race-fixture",
        slot: "@slot/bg-output",
        title: "Background",
        node: { t: "section", children: [{ t: "log", path, live: true }] },
        webRenderer: false,
        mobileFallback: "x",
        updatedAt: new Date().toISOString(),
      },
    ]);
    return f;
  };
  const tmp = () => mkdtempSync(join(tmpdir(), "pifi-log-"));

  it("serves the tail of a log a panel shows", async () => {
    const path = join(tmp(), "a.log");
    writeFileSync(path, "one\ntwo\n");
    const f = await withLog(path);
    await expect(f.sup.adapterLog("ses_race", "race-fixture", path)).resolves.toEqual({
      text: "one\ntwo\n",
      size: 8,
      truncated: false,
      missing: false,
    });
  });

  it("refuses a path no panel shows and an adapter that is not active", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.log"), "a");
    writeFileSync(join(dir, "b.log"), "b");
    const f = await withLog(join(dir, "a.log"));
    await expect(f.sup.adapterLog("ses_race", "race-fixture", join(dir, "b.log"))).rejects.toThrow(
      "No such adapter log",
    );
    await expect(f.sup.adapterLog("ses_race", "other", join(dir, "a.log"))).rejects.toThrow(
      "No such adapter log",
    );
  });

  it("reports a missing file and cuts a long one at a line start", async () => {
    const dir = tmp();
    const f = await withLog(join(dir, "none.log"));
    await expect(
      f.sup.adapterLog("ses_race", "race-fixture", join(dir, "none.log")),
    ).resolves.toMatchObject({
      missing: true,
      text: "",
    });
    const big = join(dir, "big.log");
    writeFileSync(big, `${"x".repeat(100)}\n`.repeat(700));
    const g = await withLog(big);
    const out = await g.sup.adapterLog("ses_race", "race-fixture", big);
    expect(out.truncated).toBe(true);
    expect(out.size).toBe(70700);
    expect(out.text.startsWith("x")).toBe(true);
    expect(out.text.length).toBeLessThan(65536);
    expect(out.text.split("\n").every((line) => line === "" || line.length === 100)).toBe(true);
  });
});
