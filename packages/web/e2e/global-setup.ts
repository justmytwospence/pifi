/**
 * Starts the real stack for the browser tests: a coordinator serving packages/web/dist, two host
 * agents running real Pi against the mock model (with the fixture extensions), and a temp Git
 * checkout on each attached to one catalog Project. `e2e-host` runs Pi over RPC (existing specs,
 * tasks); `e2e-pty-host`, the Project's default, runs interactive Pi in PTY holders. Each has its
 * own Pi agent directory, host state and checkout. Seed data uses the REST API with the admin
 * token. Nothing is built here: run `pnpm build` first.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCoordinator, createLogger } from "../../coordinator/dist/index.js";
import { runHostAgent } from "../../host-agent/dist/index.js";
import { socketDirs, sweepHolders } from "../../pi-runtime/dist/index.js";
import {
  fixtureExtensionPath,
  fixtureRepository,
  type MockScript,
  makePiEnv,
  makeRepo,
  piBin,
  startMockModel,
  when,
} from "../../test-fixtures/dist/index.js";
import { e2eRepositoryProvider, seedCatalogProject } from "./fixtures/catalog";
import { E2E_PORT, E2E_URL, type E2EState } from "./state";

const here = fileURLToPath(new URL(".", import.meta.url));
const webDist = join(here, "..", "dist");

const LONG_TEXT = Array.from(
  { length: 40 },
  (_, i) =>
    `Paragraph ${i + 1} of the long answer. PiFi keeps the reading position while new events arrive, so this text is long enough to scroll.`,
).join("\n\n");

export const MOCK_SCRIPT: MockScript = [
  {
    when: when.userSays("LONG-TRANSCRIPT"),
    reply: {
      text: "Checking the status first.",
      toolCalls: [{ name: "fixture_status", arguments: {} }],
    },
  },
  { when: when.toolResult("fixture_status"), reply: { text: LONG_TEXT } },
  {
    when: when.userSays("ASK-FRUIT"),
    reply: { toolCalls: [{ name: "fixture_select", arguments: {} }] },
  },
  { when: when.toolResult("fixture_select"), reply: { text: "Thanks for picking a fruit." } },
  {
    when: when.userSays("ASK-TOPPINGS"),
    reply: {
      toolCalls: [
        {
          name: "ask_user_question",
          arguments: {
            questions: [
              {
                question: "Which toppings do you want?",
                header: "Toppings",
                multiSelect: true,
                options: [
                  { label: "Cheese", description: "Melted" },
                  { label: "Olives", description: "Black" },
                  { label: "Basil", description: "Fresh" },
                ],
              },
            ],
          },
        },
      ],
    },
  },
  {
    when: when.toolResult("ask_user_question"),
    reply: (req) => ({ text: `Got your toppings. ${req.lastText}` }),
  },
  {
    when: when.userSays("SLOW-TASK"),
    reply: { toolCalls: [{ name: "fixture_slow", arguments: { ms: 3_600_000 } }] },
  },
  { when: when.toolResult("fixture_slow"), reply: { text: "Slow work finished." } },
  {
    when: when.userSays("TOOL-ROWS"),
    reply: {
      text: "Running a check.",
      toolCalls: [{ name: "bash", arguments: { command: "echo tool-rows-out; exit 3" } }],
    },
  },
  { when: when.toolResult("bash"), reply: { text: "Check finished." } },
  {
    when: when.userSays("LONG-PALETTE-REPLY"),
    reply: { text: Array.from({ length: 24 }, (_, i) => `Reply paragraph ${i + 1}.`).join("\n\n") },
  },
  {
    when: when.userSays("PORTABLE-ROLLOUT:"),
    reply: (req) => rollout(req.lastText, false),
  },
  {
    when: when.userSays("PORTABLE-SUCCESSOR:"),
    reply: (req) => rollout(req.lastText, true),
  },
  {
    when: when.userSays("PORTABLE-PLAN:"),
    reply: (req) => {
      const id = /PORTABLE-PLAN:([a-z0-9-]+)/.exec(req.lastText)?.[1];
      if (!id) throw new Error("The plan fixture prompt needs a run id");
      return { toolCalls: [{ name: "fixture_plan", arguments: { id } }] };
    },
  },
  { when: when.toolResult("fixture_plan"), reply: (req) => ({ text: `Result: ${req.lastText}` }) },
  {
    when: when.userSays("CODE-SAMPLES"),
    reply: () => ({
      text: CODE_SAMPLES,
      toolCalls: [{ name: "bash", arguments: { command: HEREDOC } }],
    }),
  },
  {
    when: when.toolResult("fixture_rollout"),
    reply: (req) => ({ text: `Rollout result: ${req.lastText}` }),
  },
  {
    when: when.userSays("E2E-EDIT:"),
    reply: (req) => {
      const name = /E2E-EDIT:([a-z0-9-]+)/.exec(req.lastText)?.[1];
      if (!name) throw new Error("E2E-EDIT needs a lowercase file stem");
      return {
        toolCalls: [
          { name: "bash", arguments: { command: `echo 'release note ${name}' > ${name}.md` } },
        ],
      };
    },
  },
  {
    when: (req) => req.lastRole === "user",
    reply: (req) => ({ text: `Received: ${req.lastText.slice(0, 200)}` }),
  },
];

/** Prints ripgrep's `path:line:source` lines: an embedded script and recognizable output. */
const HEREDOC = [
  "set -e; python3 - <<'PY'",
  "import json",
  'for n, line in enumerate(["export const total = 3;", "return total;"], 1):',
  '    print(f"src/sum.ts:{n}:{line}")',
  "PY",
].join("\n");

const CODE_SAMPLES = [
  "Narrow table:",
  "| Step | What happens |\n| --- | --- |\n| Build | The release is assembled from the notes, checked for missing entries and put aside for review. |\n| Ship | Nothing moves until someone says so. |",
  "Wide table:",
  `| ${Array.from({ length: 12 }, (_, i) => `Column${i + 1}`).join(" | ")} |\n|${" --- |".repeat(12)}\n| ${Array.from({ length: 12 }, (_, i) => `value_${i + 1}_identifier`).join(" | ")} |`,
  "```py\ndef total(items):\n    return sum(items)  # all of them\n```",
  "```c++\nint main() { return 0; }\n```",
].join("\n\n");

function rollout(text: string, successor: boolean) {
  const id = /PORTABLE-(?:ROLLOUT|SUCCESSOR):([a-z0-9-]+)/.exec(text)?.[1];
  if (!id) throw new Error("The portable fixture prompt needs a run id");
  return { toolCalls: [{ name: "fixture_rollout", arguments: { id, successor } }] };
}

const RELEASE_BRANCH = "release-check";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
}

type Json = any;

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 60_000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`e2e setup: timed out waiting for ${label}${last ? ` (${String(last)})` : ""}`);
}

export default async function globalSetup(): Promise<void> {
  if (!existsSync(join(webDist, "index.html"))) {
    throw new Error(`packages/web/dist is missing; run \`pnpm build\` first (${webDist})`);
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pifi-e2e-")));
  const logFile = join(root, "coordinator.log");
  const hostLog = join(root, "host.log");
  const ptyHostLog = join(root, "pty-host.log");
  console.log(`[e2e] temp root ${root} (logs: coordinator.log, host.log, pty-host.log)`);

  mkdirSync(join(root, "fake-gh"), { recursive: true });
  const mock = await startMockModel([
    {
      when: (req) => {
        appendFileSync(
          join(root, "mock-requests.jsonl"),
          `${JSON.stringify({ lastRole: req.lastRole, lastText: req.lastText, lastToolName: req.lastToolName })}\n`,
        );
        return false;
      },
      reply: {},
    },
    {
      when: when.userSays("PHASE3-WRITE:"),
      reply: (req) => {
        const token = /PHASE3-WRITE:([A-Za-z0-9_-]+)/.exec(req.lastText)?.[1];
        const path = Buffer.from(token ?? "", "base64url").toString();
        if (!path.startsWith(`${root}/`) || path.includes(".."))
          throw new Error("Phase three write escaped the isolated e2e root");
        return {
          toolCalls: [
            {
              name: "bash",
              arguments: {
                command: `printf phase-three-approved > '${path.replaceAll("'", "'\\''")}'`,
              },
            },
          ],
        };
      },
    },
    {
      when: (req) =>
        req.lastRole === "user" &&
        req.lastText.startsWith("# Issue pifi-e2e/fixture#17: Fixture issue 17"),
      reply: { text: "Phase three issue finished." },
    },
    ...MOCK_SCRIPT,
  ]);
  // One Pi agent directory per host, so their sessions and settings never mix.
  const pi = makePiEnv({ mockUrl: mock.url });
  const ptyPi = makePiEnv({ mockUrl: mock.url });
  const hostEnv = (env: Record<string, string>) => ({
    ...env,
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
  });

  // Repo with uncommitted changes in the main checkout: Changes lists three files.
  const demoRepo = fixtureRepository("pifi-e2e", "demo");
  const repo = makeRepo({ remote: demoRepo.cloneUrl });
  writeFileSync(join(repo.path, "README.md"), "# test repo\n\nEdited by the e2e setup.\n");
  mkdirSync(join(repo.path, "src"), { recursive: true });
  const wide = `export const wide = "${"x".repeat(400)}";\n`;
  writeFileSync(
    join(repo.path, "src", "wide.ts"),
    `// A file with a very long line.\n${wide}export const short = 1;\n`,
  );
  mkdirSync(join(repo.path, "docs"), { recursive: true });
  writeFileSync(join(repo.path, "docs", "guide.md"), "# Guide\n\nFirst line.\nSecond line.\n");
  const changedFiles = ["README.md", "docs/guide.md", "src/wide.ts"];

  // The second machine's clone of the same repository, then the same branch in a linked
  // worktree on each (outside the checkouts, so their Changes lists stay as they are).
  const ptyRepoPath = join(root, "pty-repo");
  git(root, "clone", "-q", repo.path, ptyRepoPath);
  git(ptyRepoPath, "remote", "set-url", "origin", demoRepo.cloneUrl);
  git(ptyRepoPath, "config", "user.name", "PiFi Test");
  git(ptyRepoPath, "config", "user.email", "test@pifi.invalid");
  git(ptyRepoPath, "config", "commit.gpgsign", "false");
  const releasePaths = {
    rpc: join(root, "worktrees", "rpc-release-check"),
    pty: join(root, "worktrees", "pty-release-check"),
  };
  git(repo.path, "worktree", "add", "-q", "-b", RELEASE_BRANCH, releasePaths.rpc);
  git(ptyRepoPath, "worktree", "add", "-q", "-b", RELEASE_BRANCH, releasePaths.pty);

  const coordinator = createCoordinator({
    dataDir: join(root, "coordinator"),
    listen: { host: "127.0.0.1", port: E2E_PORT },
    publicUrl: E2E_URL,
    trustedOrigins: [E2E_URL, `http://localhost:${E2E_PORT}`],
    webDist,
    rateLimits: false,
    setupHint: false,
    // Ask PiFi is on by default; it must not start sessions on its own during the tests.
    overseerWakes: false,
    // Automation items only move when a test ticks them.
    automationEngineTickMs: 0,
    repositoryProvider: e2eRepositoryProvider(root),
    logger: createLogger({ level: "info", destination: createWriteStream(logFile) }),
  });
  const adminToken = coordinator.adminToken;

  const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
    const res = await fetch(`${E2E_URL}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return json;
  };

  type Agent = Awaited<ReturnType<typeof runHostAgent>>;
  const agents: Agent[] = [];
  const ptyState = join(root, "pty-host-state");
  let tornDown = false;
  const teardown = async (keep = !!process.env.SY_E2E_KEEP) => {
    if (tornDown) return;
    tornDown = true;
    const errors: unknown[] = [];
    const attempt = (step: () => unknown) =>
      Promise.resolve()
        .then(step)
        .catch((err) => errors.push(err));
    for (const agent of agents) await attempt(() => agent.stop({ terminals: "stop" }));
    // Holders outlive their agent: end the ones it no longer held (asleep, mid-start, lost).
    await attempt(async () => {
      const runtimeDir = join(ptyState, "runtime");
      const dirs = socketDirs(runtimeDir);
      await sweepHolders({ dirs, keep: new Set() });
      // An exit receipt precedes the holder closing its server and unlinking its socket.
      await waitFor(
        "fixture terminal holders to close",
        async () =>
          dirs.every(
            (dir) =>
              !existsSync(dir) || !readdirSync(dir).some((name) => /^term-.*\.sock$/.test(name)),
          ),
        10_000,
      );
      // The short /tmp fallback for long socket paths belongs to this runtime alone.
      for (const dir of dirs) if (dir !== runtimeDir) rmSync(dir, { recursive: true, force: true });
    });
    await attempt(() => coordinator.stop());
    await attempt(() => mock.close());
    if (keep || errors.length) console.log(`[e2e] kept ${root}`);
    else {
      pi.cleanup();
      ptyPi.cleanup();
      repo.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
    if (errors.length) {
      const details = errors.map((e) => (e instanceof Error ? e.message : String(e)));
      throw new AggregateError(errors, `e2e teardown failed: ${details.join("; ")}`);
    }
  };
  (globalThis as { __syE2ETeardown?: () => Promise<void> }).__syE2ETeardown = () => teardown();

  try {
    await coordinator.start();
    // Listing a Project requires only the catalog, even before the first host enrolls.
    const listed = await seedCatalogProject(api, root, demoRepo.owner, demoRepo);

    const startHost = async (options: {
      name: string;
      stateDir: string;
      env: Record<string, string>;
      terminal: boolean;
      extensions: string[];
    }) => {
      const { name, terminal } = options;
      const enrollment = await api("POST", "/api/hosts/enrollments");
      const res = await fetch(`${E2E_URL}/api/hosts/enroll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: enrollment.token, name, platform: process.platform }),
      });
      if (res.status !== 201) throw new Error(`host enroll failed: ${await res.text()}`);
      const { hostId, credential } = (await res.json()) as { hostId: string; credential: string };
      const logger = createLogger({
        level: "info",
        destination: createWriteStream(terminal ? ptyHostLog : hostLog),
      });
      const agent = await runHostAgent({
        config: { coordinatorUrl: E2E_URL, hostId, credential, name },
        stateDir: options.stateDir,
        piBin: piBin(),
        env: hostEnv(options.env),
        extraExtensions: options.extensions,
        // Core bundles no adapters: the e2e ask-user-question adapter is an owner adapter.
        ownerAdapterDir: join(here, "fixtures", "adapters"),
        handleSignals: false,
        terminalSessions: terminal,
        backoffMs: [100, 200, 500],
        logger: logger as never,
      });
      agents.push(agent);
      if (agent.terminalSessions !== terminal) {
        throw new Error(`${name} cannot run terminal sessions; the PTY holder is required`);
      }
      await waitFor(`${name} connected`, async () => {
        const h = await api("GET", `/api/hosts/${hostId}`);
        return (h.host ?? h).connectivity === "connected";
      });
      return hostId;
    };
    const extensions = [fixtureExtensionPath(), join(here, "fixtures", "ask-extension.js")];
    const hostId = await startHost({
      name: "e2e-host",
      stateDir: join(root, "host-state"),
      env: pi.env,
      terminal: false,
      extensions,
    });
    const ptyHostId = await startHost({
      name: "e2e-pty-host",
      stateDir: ptyState,
      env: ptyPi.env,
      terminal: true,
      extensions: [...extensions, join(here, "fixtures", "portable-extension.js")],
    });

    await api("POST", `/api/projects/${listed.id}/checkouts`, { hostId, path: repo.path });
    await api("POST", `/api/projects/${listed.id}/checkouts`, {
      hostId: ptyHostId,
      path: ptyRepoPath,
    });
    const project = await api("PATCH", `/api/projects/${listed.id}`, {
      name: "Demo project",
      defaultHostId: hostId,
      maxConcurrentRuns: 1,
    });
    // One harmless named command, in the host's own state directory (power-tools.spec.ts).
    const actions = [
      { id: "status", label: "Git status", command: "git status --short", timeoutSeconds: 30 },
    ];
    writeFileSync(
      join(root, "host-state", "quick-actions.json"),
      JSON.stringify({
        version: 1,
        projects: [{ projectId: project.id, checkoutPath: realpathSync(repo.path), actions }],
      }),
      { mode: 0o600 },
    );
    const workspaceOn = (host: string, wanted: (w: Json) => boolean, label: string) =>
      waitFor<Json>(label, async () => {
        const p = await api("GET", `/api/projects/${project.id}`);
        return p.workspaces?.find((w: Json) => w.hostId === host && wanted(w));
      });
    const isMain = (w: Json) => w.provenance === "main";
    const isRelease = (w: Json) => w.branch === RELEASE_BRANCH;
    const workspaceId: string = (await workspaceOn(hostId, isMain, "main workspace")).id;
    const ptyMain = await workspaceOn(ptyHostId, isMain, "PTY main workspace");
    const rpcReleaseId: string = (await workspaceOn(hostId, isRelease, "release worktree")).id;
    const ptyReleaseId: string = (await workspaceOn(ptyHostId, isRelease, "PTY release worktree"))
      .id;

    const newSession = async (title: string, prompt: string, existingId = workspaceId) =>
      (
        await api("POST", "/api/sessions", {
          projectId: project.id,
          workspace: { existingId },
          title,
          prompt,
        })
      ).id as string;
    const sessionWhere = (id: string, pred: (s: Json) => boolean, label: string) =>
      waitFor(label, async () => pred(await api("GET", `/api/sessions/${id}`)));

    const long = await newSession(
      "Long transcript session",
      "LONG-TRANSCRIPT please answer at length",
    );
    const question = await newSession("Question session", "ASK-FRUIT please");

    await sessionWhere(
      long,
      (s) => s.runtime === "idle" && !!s.lastAssistantText,
      "long session idle",
    );
    await waitFor("pending fixture_select", async () => {
      const list = await api("GET", `/api/interactions?sessionId=${question}`);
      const items: Json[] = Array.isArray(list) ? list : (list.items ?? []);
      return items.some((i) => i.state === "pending");
    });

    // One session per release worktree. The PTY one proves interactive Pi is really running.
    const releaseSession = async (title: string, existingId: string) => {
      const id = await newSession(title, `hello from ${RELEASE_BRANCH}`, existingId);
      await sessionWhere(id, (s) => s.runtime === "idle" && !!s.lastAssistantText, title);
      return { id, title };
    };
    const rpcRelease = await releaseSession("RPC release check", rpcReleaseId);
    const ptyRelease = await releaseSession("Terminal release check", ptyReleaseId);
    await sessionWhere(ptyRelease.id, (s) => s.terminal === true, "PTY session in a terminal");

    // Tasks in every column. maxConcurrentRuns 1 keeps later Ready tasks queued. Tasks and the
    // automation name the RPC host: the Project's default becomes the PTY host below.
    const task = (body: Json) =>
      api("POST", "/api/tasks", { projectId: project.id, ...body, policy: { hostId } });
    const taskWhere = (id: string, pred: (t: Json) => boolean, label: string) =>
      waitFor(
        label,
        async () => {
          const t = await api("GET", `/api/tasks/${id}`);
          return pred(t) ? t : null;
        },
        90_000,
      );

    const review = await task({
      title: "Review the greeting copy",
      objective: "Write a short greeting.",
      acceptanceCriteria: ["The greeting is friendly"],
      state: "ready",
    });
    const reviewed = await taskWhere(review.id, (t) => t.state === "review", "task in review");

    const done = await task({
      title: "Ship the changelog",
      objective: "Summarize the changes.",
      state: "ready",
    });
    await taskWhere(done.id, (t) => t.state === "review", "second task in review");
    await api("POST", `/api/tasks/${done.id}/accept`, { confirm: true });
    await taskWhere(done.id, (t) => t.state === "done", "task done");

    const running = await task({
      title: "Long running migration",
      objective: "SLOW-TASK keep working for a long time.",
      priority: 1,
      state: "ready",
    });
    const runningTask = await taskWhere(
      running.id,
      (t) => t.state === "in_progress" && !!t.sessionId,
      "task in progress",
    );
    await sessionWhere(
      runningTask.sessionId,
      (s) => s.runtime === "running",
      "running task session",
    );

    const ready = await task({
      title: "Queued follow-up work",
      objective: "Wait for the project slot.",
      state: "ready",
    });
    const backlog = await task({
      title: "Plan the onboarding flow",
      objective: "Sketch the steps.",
      acceptanceCriteria: ["Steps are listed"],
    });
    for (let i = 1; i <= 8; i++) {
      await task({ title: `Backlog idea ${i}`, objective: `Idea number ${i}.` });
    }

    const automation = await api("POST", "/api/automations", {
      name: "Nightly dependency check",
      enabled: false,
      projectId: project.id,
      hostId,
      trigger: { kind: "cron", expr: "0 3 * * *", timezone: "UTC" },
      template: {
        title: "Check dependencies",
        objective: "Look for outdated dependencies.",
        acceptanceCriteria: [],
        priority: 2,
      },
    });

    // From here on, launches that name no host are interactive.
    await api("PATCH", `/api/projects/${project.id}`, { defaultHostId: ptyHostId });

    const state: E2EState = {
      baseURL: E2E_URL,
      adminToken,
      root,
      repoPath: repo.path,
      hostId,
      hostName: "e2e-host",
      projectId: project.id,
      projectName: "Demo project",
      workspaceId,
      releaseBranch: RELEASE_BRANCH,
      rpcRelease: {
        workspaceId: rpcReleaseId,
        path: releasePaths.rpc,
        sessionId: rpcRelease.id,
        title: rpcRelease.title,
      },
      pty: {
        hostId: ptyHostId,
        hostName: "e2e-pty-host",
        repoPath: ptyRepoPath,
        checkoutId: ptyMain.checkoutId,
        release: {
          workspaceId: ptyReleaseId,
          path: releasePaths.pty,
          sessionId: ptyRelease.id,
          title: ptyRelease.title,
        },
        outcomesFile: join(ptyPi.agentDir, "e2e-outcomes.jsonl"),
      },
      sessions: { long, question },
      tasks: {
        backlog: backlog.id,
        ready: ready.id,
        running: running.id,
        review: review.id,
        done: done.id,
      },
      runningSessionId: runningTask.sessionId,
      reviewSessionId: reviewed.sessionId,
      automationId: automation.id,
      changedFiles,
    };
    const stateFile = join(root, "state.json");
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    process.env.SY_E2E_STATE = stateFile;
  } catch (err) {
    console.error(`[e2e] setup failed; logs kept in ${root}`);
    await teardown(true).catch((cleanup) => console.error("[e2e] cleanup failed", cleanup));
    throw err;
  }
}
