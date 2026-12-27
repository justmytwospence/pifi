import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ManagedSession,
  PiTerminalProcess,
  spawnHolder,
  terminalSupport,
} from "@pifi/pi-runtime";
import type {
  AdapterInfo,
  CommandView,
  HostCommand,
  HostEvent,
  Interaction,
  Panel,
  Profile,
  SessionAdaptersResult,
  TranscriptItem,
  UINode,
} from "@pifi/protocol";
import { ADAPTER_CONTRACT_FEATURE } from "@pifi/protocol";
import {
  type MockModelServer,
  type MockScript,
  makePiEnv,
  type PiEnv,
  piBin,
  realPiSkipReason,
  requirePi,
  startMockModel,
} from "@pifi/test-fixtures";
// The compatibility tests drive the real host agent (supervisor, adapter catalog, interactions)
// through the same fake coordinator the other host-agent tests use.
import { expect } from "vitest";
import { makeRuntimeTerminalScope } from "../../../pi-runtime/test/terminal-scope.js";
import { type HostAgentHandle, runHostAgent, silentLogger } from "../../src/index.js";
import { FakeCoordinator, mockProfile, sleep, startCommand, waitFor } from "../helpers.js";

export { waitFor };

type ResourceSnapshot = Awaited<ReturnType<ManagedSession["resources"]>>;

/** Suite checkout. Required checks fail rather than skip when it is unavailable. */
export const PLUGINS_DIR = process.env.PIFI_PI_PLUGINS_DIR ?? "";

export type PluginName =
  | "pi-ask-user-question"
  | "pi-tool-gate"
  | "pi-plan-mode"
  | "pi-todo"
  | "pi-bg"
  | "pi-subagents"
  | "pi-status-footer"
  | "pi-cache-guard"
  | "pi-clear-screen"
  | "pi-compact-plan"
  | "pi-mermaid"
  | "pi-model-families"
  | "pi-model-waterfall"
  | "pi-pressure"
  | "pi-prose-width"
  | "pi-recap"
  | "pi-reload-all"
  | "pi-rewind"
  | "pi-ship"
  | "pi-sidebar"
  | "pi-system1"
  | "pi-cc-render"
  | "pi-context"
  | "pi-copy"
  | "pi-diff-review"
  | "pi-herdr"
  | "pi-history-search"
  | "pi-interactive-shell"
  | "pi-issues"
  | "pi-mcp-device-login"
  | "pi-next-prompt"
  | "pi-stash"
  | "pi-trends"
  | "pi-vim";

export const pluginDir = (name: PluginName) => join(PLUGINS_DIR, "packages", name);

/** A plugin's extension entry as the suite's root manifest declares it (paths differ). */
export function pluginExtension(name: PluginName, suiteDir = PLUGINS_DIR): string {
  const manifest = JSON.parse(readFileSync(join(suiteDir, "package.json"), "utf8"));
  const entry = (manifest.pi.extensions as string[])
    .map((path) => path.replace(/^\.\//, ""))
    .find((path) => path.startsWith(`packages/${name}/`));
  if (!entry) throw new Error(`The suite manifest declares no extension for ${name}`);
  return entry;
}

/**
 * Whether the suite has typed dialogs (`present`) and the remote surfaces built on them. Older
 * compatibility pins skip only the cases that need them; a suite that has them runs every one.
 */
export function portableSuite(): boolean {
  return (
    PLUGINS_DIR !== "" && existsSync(join(PLUGINS_DIR, "packages/pi-tool-gate/src/portable.ts"))
  );
}

/**
 * The `settings.json` `packages` entry that loads `plugins` from the pi-plugins checkout, the way
 * an installed suite is found in production: Pi loads only these extensions (no skills, prompts
 * or themes), and the host's plugin tier reads the adapters from the root `pifi.adapter`.
 */
export function pluginPackages(plugins: PluginName[], suiteDir = PLUGINS_DIR) {
  return [
    {
      source: suiteDir,
      extensions: plugins.map((name) => pluginExtension(name, suiteDir)),
      skills: [],
      prompts: [],
      themes: [],
    },
  ];
}

/** Why the compat tests skip, or null when they must run. */
export function compatSkipReason(): string | null {
  const required = process.env.PIFI_REQUIRE_PI_PLUGINS === "1";
  const reason =
    realPiSkipReason() ??
    (!PLUGINS_DIR
      ? "PIFI_PI_PLUGINS_DIR is not set"
      : !existsSync(join(PLUGINS_DIR, "package.json"))
        ? `pi-plugins not found at ${PLUGINS_DIR}`
        : null);
  if (required) {
    if (reason) throw new Error(`Required plugin compatibility: ${reason}`);
    if (!portableSuite()) throw new Error("Required plugin compatibility: missing typed dialogs");
    if (!terminalSupport().ok)
      throw new Error("Required plugin compatibility: missing PTY support");
    requirePi();
  }
  return reason;
}

/** A successful fenced read proves configuration, not merely an advertised hello. */
export async function resourceSnapshot(h: CompatHarness, s: CompatSession) {
  const live = h.agent.supervisor.managedSession(s.id)!;
  const hello = live.bridgeFeatures;
  expect(hello?.capabilities.resourceSnapshot).toBe(true);
  const snapshot = await live.resources();
  expect(snapshot).toMatchObject({
    cwd: h.pi.cwd,
    runtimeId: hello!.runtimeId,
    nativeSessionId: hello!.nativeSessionId,
    bindingId: expect.any(String),
  });
  expect(snapshot.bindingId).not.toBe("");
  expect(live.bridgeFeatures).toEqual(hello);
  return snapshot;
}

/**
 * Poll the live bridge's own snapshot until it matches. Only this read is retried: it is refused
 * while a reloaded runtime is being bound to the controller, so a match also proves it is bound.
 */
export async function waitForResources(
  h: CompatHarness,
  s: CompatSession,
  match: (snapshot: ResourceSnapshot) => boolean,
  label: string,
  timeoutMs = 30000,
): Promise<ResourceSnapshot> {
  const live = h.agent.supervisor.managedSession(s.id)!;
  const end = Date.now() + timeoutMs;
  let last = "";
  for (;;) {
    try {
      const snapshot = await live.resources();
      if (match(snapshot)) return snapshot;
      const { runtimeId, hasEditorDraft, pendingDialogs } = snapshot;
      last = JSON.stringify({ runtimeId, hasEditorDraft, pendingDialogs });
    } catch (error) {
      last = String(error);
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}; last: ${last}`);
    await sleep(20);
  }
}

/**
 * Run a command that reloads Pi's extensions, until the new runtime is bound to the host and its
 * adapters have reopened. The host refuses prompts while they reload.
 */
export async function promptReload(
  h: CompatHarness,
  s: CompatSession,
  command: string,
): Promise<void> {
  const before = await waitForResources(h, s, () => true, `${command}: a bound runtime`);
  const adapters = () => h.agent.supervisor.sessionAdapters(s.id);
  const generation = adapters().generation;
  await s.prompt(command);
  await waitForResources(
    h,
    s,
    (now) => now.runtimeId !== before.runtimeId,
    `${command}: the reloaded runtime`,
    60000,
  );
  await waitFor(
    () => adapters().generation !== generation && adapters().blockedReason === null,
    60000,
    `${command}: the reopened adapters`,
  );
}

/**
 * Press Enter on the draft a command left in the terminal editor, and wait for its run. A terminal
 * command's receipt comes before its dialogs, so the draft is awaited rather than assumed.
 */
export async function submitDraft(
  h: CompatHarness,
  s: CompatSession & { terminal: { write(keys: string): void } },
): Promise<void> {
  await waitForResources(
    h,
    s,
    (now) => now.hasEditorDraft && now.pendingDialogs === 0,
    "the draft in the terminal editor, with every dialog closed",
  );
  const before = s.settledCount();
  s.terminal.write("\r");
  await s.waitSettled(before);
}

/** Resource inspection and effective trust/source provenance are separate capabilities. */
export async function effectiveResourcesSupported(h: CompatHarness, s: CompatSession) {
  const snapshot = await resourceSnapshot(h, s);
  const result = h.agent.supervisor.sessionAdapters(s.id);
  expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  const legacy = result.diagnostics.some((d) => /legacy user-scope/i.test(d.message));
  if (legacy) {
    // Only an actual missing trust API may explain this supported-version fallback.
    // In particular, a failed configure/resolver must never escape the 1.5 assertions.
    const evidence = JSON.stringify({ snapshot, diagnostics: result.diagnostics });
    expect(requirePi(), evidence).toMatch(/^1\.4\./);
    expect(snapshot.projectTrusted, evidence).toBeNull();
    expectLegacyDiscovery(result);
    return false;
  }
  expect(snapshot.projectTrusted).not.toBeNull();
  const reported = new Set(snapshot.reportedExtensionPaths.map((path) => realpathSync(path)));
  for (const adapter of result.adapters.filter((a) => a.runtimeStatus === "active")) {
    if (adapter.provenance.scope === "project") expect(snapshot.projectTrusted).toBe(true);
    if (adapter.provenance.evidence === "runtime-reported") {
      expect(adapter.provenance.entrypoints.some((path) => reported.has(realpathSync(path)))).toBe(
        true,
      );
    }
  }
  return true;
}

export function expectLegacyDiscovery(result: SessionAdaptersResult): void {
  expect(result.diagnostics.some((d) => /legacy user-scope/i.test(d.message))).toBe(true);
  expect(
    result.adapters.filter((a) => a.provenance.scope === "project" && a.runtimeStatus === "active"),
  ).toEqual([]);
}

/** True only for the explicitly unsupported bound-adapter case, never a 1.5 failure escape. */
export async function legacyBoundAdapter(
  h: CompatHarness,
  s: CompatSession,
  plugin: PluginName,
  id: string,
): Promise<boolean> {
  if (await effectiveResourcesSupported(h, s)) return false;
  const manifest = JSON.parse(
    readFileSync(join(pluginDir(plugin), "src/pifi/pifi-adapter.json"), "utf8"),
  );
  if (!manifest.target?.entrypoints?.length) return false;
  const result = h.agent.supervisor.sessionAdapters(s.id);
  expectLegacyDiscovery(result);
  expect(result.adapters.find((a) => a.id === id)).toMatchObject({
    status: "disabled",
    runtimeStatus: "disabled",
    provenance: { evidence: "runtime-reported" },
  });
  expect(s.panels().filter((p) => p.adapterId === id)).toEqual([]);
  return true;
}

/**
 * Raw payloads and results per test. `.tmp*` is ignored by both git and biome (repo convention
 * for scratch output), so recorded JSON never trips the formatter.
 */
export const RESULTS_DIR = fileURLToPath(new URL("./.tmp-results/", import.meta.url));

export interface PluginInfo {
  commit: string | null;
  /** Per package: true when the pi-plugins working tree has uncommitted changes in it. */
  dirty: Record<string, boolean | null>;
  versions: Record<string, string | null>;
}

const git = (...args: string[]) =>
  execFileSync("git", ["-C", PLUGINS_DIR, ...args], { encoding: "utf8" }).trim();

export function pluginInfo(names: PluginName[]): PluginInfo {
  let commit: string | null = null;
  try {
    commit = git("rev-parse", "HEAD");
  } catch {
    // not a git checkout
  }
  const versions: Record<string, string | null> = {};
  const dirty: Record<string, boolean | null> = {};
  for (const n of names) {
    let key: string = n;
    try {
      const pkg = JSON.parse(readFileSync(join(pluginDir(n), "package.json"), "utf8"));
      key = pkg.name ?? n;
      versions[key] = pkg.version ?? null;
    } catch {
      versions[key] = null;
    }
    try {
      dirty[key] = commit ? git("status", "--porcelain", "--", `packages/${n}`) !== "" : null;
    } catch {
      dirty[key] = null;
    }
  }
  return { commit, dirty, versions };
}

/** Write a result record under `.tmp-results/<name>.json` for docs/compatibility.md. */
export function recordResult(name: string, data: Record<string, unknown>): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    join(RESULTS_DIR, `${name}.json`),
    `${JSON.stringify({ at: new Date().toISOString(), piVersion: requirePi(), ...data }, null, 2)}\n`,
  );
}

export interface CompatHarness {
  coord: FakeCoordinator;
  agent: HostAgentHandle;
  mock: MockModelServer;
  pi: PiEnv;
  /** Actual suite used by this harness (a writable temp copy when requested). */
  suiteDir: string;
  /** The active adapter `id` from the host's latest `adapters.updated` event. */
  adapter(id: string): AdapterInfo | undefined;
  /** Start a session in the isolated Pi cwd, recording every raw Pi UI request. */
  startSession(): Promise<CompatSession>;
  /** A session started from a terminal (`pifi run`), with its terminal. */
  startLaunchedSession(): Promise<
    CompatSession & { terminal: { write(keys: string): void; output(): string } }
  >;
  dispose(): Promise<void>;
}

export interface CompatSession {
  id: string;
  /** Raw `extension_ui_request` payloads as Pi sent them. */
  uiRequests: any[];
  /** Every `extension_ui_response` body the host wrote to Pi. */
  uiResponses: { id: string; body: any }[];
  /** Raw Pi session events (tool_execution_*, entry_appended, message_end, ...). */
  piEvents: any[];
  /** Raw `tool_execution_end` events for `name`. */
  toolEnds(name: string): any[];
  prompt(text: string): Promise<unknown>;
  interactions(): Interaction[];
  /** Latest state of each interaction, in creation order. */
  latestInteractions(): Interaction[];
  items(): TranscriptItem[];
  /** Latest version of each transcript item, in first-seen order. */
  latestItems(): TranscriptItem[];
  panels(): Panel[];
  settledCount(): number;
  waitSettled(after: number, timeoutMs?: number): Promise<void>;
  answer(
    i: Interaction,
    response: Extract<HostCommand, { type: "session.answer" }>["response"],
  ): Promise<any>;
}

let n = 0;

/** Credentials that would let a plugin call a network model (System 1 judges, classifiers). */
export const NETWORK_CREDENTIALS = [
  "TYPESAFE_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];

export async function startCompatHarness(opts: {
  plugins: PluginName[];
  script: MockScript;
  settings?: Record<string, unknown>;
  /** Explicit settings override the default user-scope package entry. */
  userPackages?: unknown[];
  projectPackages?: unknown[];
  projectSettings?: Record<string, unknown>;
  projectTrust?: Profile["projectTrust"];
  terminalSessions?: boolean;
  /** Copy sources into the temp root; dependency symlinks remain read-only test inputs. */
  writableSuite?: boolean;
  /** Write extra files into the isolated agent dir before Pi starts. */
  agentFiles?: Record<string, string>;
  /** Extra environment for Pi and the host (fake CLIs on PATH, a fake Herdr). */
  env?: Record<string, string>;
  /**
   * Give Pi an empty temp HOME (default true), so user-level plugin config (~/.config/...),
   * skills (~/.agents) and plugin state outside PI_CODING_AGENT_DIR (pi-bg's ~/.pi/agent/bg)
   * stay inside the test.
   */
  isolateHome?: boolean;
}): Promise<CompatHarness> {
  requirePi();
  const scope = makeRuntimeTerminalScope(PiTerminalProcess);
  let ownedCoord: FakeCoordinator | undefined;
  let ownedMock: MockModelServer | undefined;
  let ownedPi: PiEnv | undefined;
  let ownedAgent: HostAgentHandle | undefined;
  scope.onStop(async () => ownedAgent?.stop({ terminals: "stop" }));
  let disposal: Promise<void> | undefined;
  const dispose = () =>
    (disposal ??= (async () => {
      const errors: unknown[] = [];
      let terminalClean = false;
      try {
        await scope.dispose();
        terminalClean = true;
      } catch (err) {
        errors.push(err);
      }
      try {
        await ownedCoord?.close();
      } catch (err) {
        errors.push(err);
      }
      try {
        await ownedMock?.close();
      } catch (err) {
        errors.push(err);
      }
      if (terminalClean)
        try {
          ownedPi?.cleanup();
        } catch (err) {
          errors.push(err);
        }
      if (errors.length) throw new AggregateError(errors, "compat harness cleanup failed");
    })());
  try {
    const coord = await FakeCoordinator.start();
    ownedCoord = coord;
    if (opts.terminalSessions) coord.welcomeFeatures = [ADAPTER_CONTRACT_FEATURE];
    const mock = await startMockModel(opts.script);
    ownedMock = mock;
    const suiteDir = opts.writableSuite ? join(scope.root, "pi-plugins") : PLUGINS_DIR;
    if (opts.writableSuite) {
      cpSync(PLUGINS_DIR, suiteDir, {
        recursive: true,
        filter: (source) =>
          !source.split(/[\\/]/).some((part) => [".git", "node_modules"].includes(part)),
      });
      for (const dir of ["", ...opts.plugins.map((name) => `packages/${name}`)]) {
        const modules = join(PLUGINS_DIR, dir, "node_modules");
        if (existsSync(modules)) symlinkSync(modules, join(suiteDir, dir, "node_modules"), "dir");
      }
    }
    const pi = makePiEnv({
      mockUrl: mock.url,
      settings: {
        // Pi 1.9.1 takes keyboard focus for its first-run animation in every fresh test HOME.
        // Start on the editor as a returning user would, not in the welcome screen.
        radiusIntroShown: true,
        ...opts.settings,
        packages:
          opts.userPackages ?? (opts.projectPackages ? [] : pluginPackages(opts.plugins, suiteDir)),
      },
    });
    ownedPi = pi;
    if (opts.projectPackages || opts.projectSettings) {
      mkdirSync(join(pi.cwd, ".pi"), { recursive: true });
      writeFileSync(
        join(pi.cwd, ".pi", "settings.json"),
        JSON.stringify({
          ...opts.projectSettings,
          ...(opts.projectPackages ? { packages: opts.projectPackages } : {}),
        }),
      );
    }
    for (const [rel, content] of Object.entries(opts.agentFiles ?? {})) {
      const p = join(pi.agentDir, rel);
      mkdirSync(join(p, ".."), { recursive: true });
      writeFileSync(p, content);
    }
    // No network judges or classifiers: blank the credentials plugins could find in our environment.
    for (const k of NETWORK_CREDENTIALS) pi.env[k] = "";
    // A headless worker may inherit its parent's workflow policy. Fixtures are independent
    // top-level sessions; real plugin-spawned children set their own inheritance afterwards.
    for (const key of [
      "PI_SUBAGENT",
      "PI_SUBAGENT_DEPTH",
      "PI_TOOL_GATE_APPROVAL",
      "PI_TOOL_GATE_WORKFLOW",
      "PI_TOOL_GATE_SCRATCH",
      "PI_TOOL_GATE_DENY_INSTEAD_OF_PROMPTING",
    ])
      pi.env[key] = "";
    if (opts.isolateHome !== false) {
      const home = join(pi.root, "home");
      mkdirSync(home, { recursive: true });
      pi.env.HOME = home;
      pi.env.XDG_CONFIG_HOME = join(home, ".config");
      pi.env.XDG_STATE_HOME = join(home, ".local", "state");
    }
    Object.assign(pi.env, opts.env);
    // No `-e` extensions and no bundled adapters: Pi loads the plugins from the settings.json
    // package entry and the host loads their adapters through the plugin tier.
    const agent = await scope.launch(
      async () =>
        (ownedAgent = await runHostAgent({
          config: {
            coordinatorUrl: coord.url,
            hostId: "hst_compat",
            credential: "secret",
            name: "compat host",
          },
          stateDir: scope.root,
          piBin: piBin(),
          env: pi!.env,
          ownerAdapterDir: join(scope.root, "owner-adapters"),
          handleSignals: false,
          terminalSessions: opts.terminalSessions ?? false,
          backoffMs: [50, 100, 200],
          logger: silentLogger(),
        })),
    );
    await coord.waitUntil(() => coord.connected, 10000, "host hello");

    const ofSession = <T>(type: string, id: string) =>
      coord.eventsOf(type, id).map((e: HostEvent) => (e as { data: T }).data);
    const latestById = <T extends { id: string }>(xs: T[]): T[] => {
      const m = new Map<string, T>();
      for (const x of xs) m.set(x.id, x);
      return [...m.values()];
    };

    const captureSession = (id: string): CompatSession => {
      const ms = agent.supervisor.managedSession(id);
      if (!ms) throw new Error("no managed session");
      const uiRequests: any[] = [];
      const uiResponses: { id: string; body: any }[] = [];
      const piEvents: any[] = [];
      ms.on("ui_request", (r: unknown) => uiRequests.push(structuredClone(r)));
      ms.on("pi_event", (e: unknown) => piEvents.push(structuredClone(e)));
      const proc = ms.process!;
      const respondUi = proc.respondUi.bind(proc);
      proc.respondUi = ((reqId: string, body: any) => {
        uiResponses.push({ id: reqId, body: structuredClone(body) });
        return respondUi(reqId, body);
      }) as typeof proc.respondUi;
      const settledCount = () =>
        coord
          .eventsOf("session.updated", id)
          .filter((e) => (e.data as { settled?: unknown }).settled != null).length;
      const s: CompatSession = {
        id,
        uiRequests,
        uiResponses,
        piEvents,
        toolEnds: (name) =>
          piEvents.filter((e) => e.type === "tool_execution_end" && e.toolName === name),
        prompt: (text) =>
          coord.ok({
            type: "session.prompt",
            sessionId: id,
            text,
            images: [],
            mode: "prompt",
            origin: "human",
            controlRevision: 1,
          }),
        interactions: () => ofSession<Interaction>("interaction.updated", id),
        latestInteractions: () => latestById(s.interactions()),
        items: () => ofSession<TranscriptItem>("transcript.item", id),
        latestItems: () => latestById(s.items()),
        panels: () => agent.supervisor.panels(id),
        settledCount,
        waitSettled: (after, timeoutMs = 60000) =>
          coord.waitUntil(() => settledCount() > after, timeoutMs, "run settled"),
        answer: (i, response) =>
          coord.ok({
            type: "session.answer",
            sessionId: id,
            interactionId: i.id,
            revision: i.revision,
            response,
            deviceId: "dev_compat",
          }),
      };
      return s;
    };

    return {
      coord,
      agent,
      mock,
      pi,
      suiteDir,
      adapter(id) {
        const last = coord.eventsOf("adapters.updated").at(-1)?.data as
          | { adapters: AdapterInfo[] }
          | undefined;
        return last?.adapters.find((a) => a.id === id && a.status === "active");
      },
      startSession: () =>
        scope.launch(async () => {
          const id = `ses_compat${Date.now()}${++n}`;
          await coord.ok(
            startCommand(id, pi.cwd, {
              profile: { ...mockProfile, projectTrust: opts.projectTrust ?? "approve" },
            }),
          );
          return captureSession(id);
        }),
      startLaunchedSession: () =>
        scope.launch(async () => {
          if (!opts.terminalSessions || !terminalSupport().ok)
            throw new Error("terminal support required");
          // A holder as `pifi run` starts it: the host adopts it with local tool permissions.
          const existing = new Set(coord.eventsOf("session.updated").map((e) => e.sessionId));
          const holder = spawnHolder({
            piBin: piBin(),
            cwd: pi.cwd,
            args: ["--provider", "mock", "--model", "mock-1"],
            env: pi.env,
            runtimeDir: join(scope.root, "runtime"),
            launch: "terminal",
          });
          // Stopped with the agent once adopted; this covers a holder that never was.
          scope.onStop(async () => holder.kill());
          let id: string | undefined;
          await coord.waitUntil(
            () => {
              const event = coord.eventsOf("session.updated").find((e) => {
                const snapshot = e.data as {
                  launch?: unknown;
                  terminal?: boolean;
                  runtime?: string;
                };
                return (
                  !existing.has(e.sessionId) &&
                  snapshot.launch === "terminal" &&
                  snapshot.terminal === true &&
                  snapshot.runtime === "idle"
                );
              });
              id = event?.sessionId;
              return !!id && !!agent.supervisor.managedSession(id);
            },
            30000,
            "launched session idle",
          );
          // Its terminal, through the host's relay as the coordinator opens it for a viewer.
          const stream = `trm_${id}`;
          coord.sendTerm(stream, { t: "open", sessionId: id!, cols: 100, rows: 30 });
          await coord.waitUntil(
            () => coord.term.some((f) => f.streamId === stream && f.msg.t === "out"),
            10000,
            "terminal output",
          );
          const output = () =>
            coord.term
              .filter((f) => f.streamId === stream)
              .map((f) =>
                f.msg.t === "out" ? Buffer.from(f.msg.d, "base64").toString("utf8") : "",
              )
              .join("")
              .slice(-100000);
          return {
            ...captureSession(id!),
            terminal: {
              write: (keys) =>
                coord.sendTerm(stream, { t: "in", d: Buffer.from(keys).toString("base64") }),
              output,
            },
          };
        }),
      dispose,
    };
  } catch (err) {
    try {
      await dispose();
    } catch (cleanup) {
      throw new AggregateError([err, cleanup], "compat setup and cleanup failed");
    }
    throw err;
  }
}

// ---- typed dialogs and remote surfaces ----

/** A presentation's nodes, through sections and lists. */
export function uiNodes(node: UINode): UINode[] {
  if (node.t === "section") return [node, ...node.children.flatMap(uiNodes)];
  if (node.t === "list") return [node, ...node.items.flatMap(uiNodes)];
  return [node];
}

export type FormNode = Extract<UINode, { t: "form" }>;

export function formOf(i: Interaction): FormNode {
  const form = uiNodes(i.presentation).find((n): n is FormNode => n.t === "form");
  if (!form) throw new Error(`no form in ${JSON.stringify(i.presentation)}`);
  return form;
}

/**
 * A form answer as a client submits it: every visible field, from `overrides`, else its initial
 * value or prefill, else (for a select) its first option.
 */
export function formResponse(i: Interaction, overrides: Record<string, unknown> = {}) {
  const values: Record<string, any> = {};
  for (const field of formOf(i).fields) {
    if (field.showIf) {
      const given = [values[field.showIf.field]].flat();
      if (!field.showIf.values.some((v) => given.includes(v))) continue;
    }
    let value = overrides[field.name];
    if (value === undefined) {
      if (field.kind === "text") value = field.prefill;
      else if (field.kind === "select") value = field.initial ?? field.options[0]?.value;
      else if (field.kind === "multiselect") value = [];
    }
    if (value !== undefined) values[field.name] = value;
  }
  return { kind: "form" as const, values };
}

export function actionResponse(i: Interaction, label: string | RegExp) {
  const actions = uiNodes(i.presentation).flatMap((n) => (n.t === "actions" ? n.actions : []));
  const action = actions.find((a) =>
    typeof label === "string" ? a.label === label : label.test(a.label),
  );
  if (!action) throw new Error(`no action ${label} in ${JSON.stringify(actions)}`);
  return { kind: "action" as const, actionId: action.id };
}

/** The next pending dialog not in `seen`, which it joins. */
export async function nextDialog(
  s: CompatSession,
  seen: Set<string>,
  label: string,
  match: (i: Interaction) => boolean = () => true,
  timeoutMs = 30000,
): Promise<Interaction> {
  let found: Interaction | undefined;
  await waitFor(
    () => {
      found = s
        .latestInteractions()
        .find((i) => i.state === "pending" && !seen.has(i.id) && match(i));
      return found !== undefined;
    },
    timeoutMs,
    label,
  );
  seen.add(found!.id);
  return found!;
}

/** A generic `select` or `input` dialog's answer: the option matching `choice`, or the text. */
export function selectResponse(i: Interaction, choice: RegExp) {
  const field = formOf(i).fields[0]!;
  const options = field.kind === "text" ? [] : field.options;
  const found = options.find((o) => choice.test(o.label));
  if (!found) throw new Error(`no option ${choice} in ${JSON.stringify(options)}`);
  return { kind: "form" as const, values: { [field.name]: found.value } };
}

export function textResponse(i: Interaction, text: string) {
  return formResponse(i, { [formOf(i).fields[0]!.name]: text });
}

/** A command PiFi shows as a web view (`pifi.web-command.v1`) instead of a terminal overlay. */
export async function commandView(s: CompatSession, command: string): Promise<CommandView> {
  const result = (await s.prompt(command)) as { disposition: string; view?: CommandView };
  expect(result, command).toMatchObject({ disposition: "view" });
  return result.view!;
}

/** The command behind a view's action, as the view's button runs it. */
export function viewCommand(view: CommandView, label: string | RegExp): string {
  const action = view.actions.find((a) =>
    typeof label === "string" ? a.label === label : label.test(a.label),
  );
  if (!action) throw new Error(`no view action ${label} in ${JSON.stringify(view.actions)}`);
  return action.command;
}

/** The text a `notify` since `from` showed. */
export const notices = (s: CompatSession, from = 0): string =>
  s.uiRequests
    .slice(from)
    .filter((r) => r.method === "notify")
    .map((r) => r.message)
    .join("\n");

/** A refused answer: `invalid_request`, with the same card still pending. */
export async function expectRefused(
  h: CompatHarness,
  s: CompatSession,
  i: Interaction,
  response: Extract<HostCommand, { type: "session.answer" }>["response"],
): Promise<void> {
  const receipt = await h.coord.command({
    type: "session.answer",
    sessionId: s.id,
    interactionId: i.id,
    revision: i.revision,
    response,
    deviceId: "dev_compat",
  });
  expect(receipt).toMatchObject({ ok: false, error: { code: "invalid_request" } });
  expect(s.latestInteractions().find((x) => x.id === i.id)?.state).toBe("pending");
}

/** Maintained plugin journeys never leave a wait only the terminal can answer. */
export function expectNoUnsupportedWait(s: CompatSession): void {
  expect(
    s
      .latestInteractions()
      .filter((i) => i.state === "unsupported" || i.source.kind === "unsupported_custom"),
  ).toEqual([]);
}

/** Tool definition (`function` object) Pi declared to the model, from recorded requests. */
export function declaredTool(mock: MockModelServer, name: string): any {
  for (const r of mock.requests) {
    const t = (r.body?.tools ?? []).find((t: any) => (t?.function?.name ?? t?.name) === name);
    if (t) return t.function ?? t;
  }
  return undefined;
}

/** Last tool transcript item for `name` (latest version). */
export function toolItem(s: CompatSession, name: string) {
  return s
    .latestItems()
    .filter((i): i is Extract<TranscriptItem, { kind: "tool" }> => i.kind === "tool")
    .filter((i) => i.data.name === name)
    .at(-1);
}
