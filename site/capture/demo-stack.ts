/**
 * A seeded demo of PiFi for the site's product visuals: a real coordinator serving the
 * built web app, two host agents running real Pi against a scripted mock model, three made-up
 * projects of a made-up `acme` organization (listed by a scripted Git provider catalog, which also
 * answers for issues and pull requests), a GitHub scope with its issues, and branches in every
 * stage. Nothing here touches real repositories, GitHub, model providers or your Pi setup.
 *
 * Run `pnpm build` at the repository root first. `node site/capture/demo-stack.ts` keeps it running
 * and prints a sign-in link; capture.ts starts it itself.
 */

import { execFileSync } from "node:child_process";
import {
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCoordinator, createLogger } from "../../packages/coordinator/dist/index.js";
import { runHostAgent } from "../../packages/host-agent/dist/index.js";
import type { GitHubViewResult, SyncedIssue } from "../../packages/protocol/dist/index.js";
import {
  FakeRepositoryProvider,
  fixtureRepository,
  type MockReply,
  type MockRequest,
  piBin,
  startMockModel,
} from "../../packages/test-fixtures/dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const webDist = join(repoRoot, "packages", "web", "dist");
const e2eFixtures = join(repoRoot, "packages", "web", "e2e", "fixtures");

type Json = any;

export interface Demo {
  url: string;
  adminToken: string;
  root: string;
  hosts: Record<string, string>;
  projects: Record<string, string>;
  sessions: Record<string, string>;
  stop(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// The made-up work: projects, branches and what the agent does on each.

interface Turn {
  text?: string;
  tool?: { name: string; arguments: Record<string, unknown> };
  /** Never answer this turn: the session stays running. */
  hold?: boolean;
}

interface BranchSeed {
  key: string;
  project: string;
  branch: string;
  title: string;
  prompt: string;
  turns: Turn[];
  issue?: number;
  pr?: { number: number; state: "OPEN" | "MERGED"; title: string };
  /** Scripted, but not opened at setup: a clip starts it from its Not started issue. */
  heldBack?: boolean;
}

const PROJECTS = [
  { key: "storefront", host: "laptop", files: storefrontFiles() },
  { key: "billing-api", host: "build-server", files: billingFiles() },
  { key: "docs", host: "laptop", files: docsFiles() },
] as const;

const RETRY_TS = `import { charge, type ChargeResult } from "../payments/client";

const DECLINE_RETRYABLE = new Set(["processing_error", "try_again_later"]);

/** Charges a card, retrying declines the issuer marks as temporary. */
export async function chargeWithRetry(order: Order, attempts: number): Promise<ChargeResult> {
  let result = await charge(order);
  for (let i = 1; i < attempts && isRetryable(result); i++) {
    await sleep(backoff(i));
    result = await charge(order);
  }
  return result;
}

const isRetryable = (r: ChargeResult) => r.status === "declined" && DECLINE_RETRYABLE.has(r.code);
`;

const FOCUS_ESCAPE_TS = `export function trapFocus(root: HTMLElement, close: () => void): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  root.addEventListener("keydown", onKey);
  return () => root.removeEventListener("keydown", onKey);
}
`;

const BRANCHES: BranchSeed[] = [
  {
    key: "retry",
    project: "storefront",
    branch: "checkout-retry",
    title: "Retry declined card payments",
    issue: 38,
    prompt:
      "A temporary card decline fails the whole checkout (#38). Retry the declines the issuer marks as temporary before the shopper sees an error.",
    turns: [
      {
        text: "I'll start with how checkout handles a failed charge.",
        tool: { name: "bash", arguments: { command: "ls src/checkout src/payments" } },
      },
      {
        text: "Checkout calls `charge()` once and shows any decline as final. I'll add a retry wrapper that only retries the decline codes the issuer marks as temporary.",
        tool: {
          name: "write",
          arguments: { path: "src/checkout/retry.ts", content: RETRY_TS },
        },
      },
      {
        text: "Before I wire it into checkout I need one decision from you.",
        tool: {
          name: "ask_user_question",
          arguments: {
            questions: [
              {
                question: "How many times should a temporary decline be retried?",
                header: "Retries",
                multiSelect: false,
                options: [
                  { label: "Once", description: "After 2 seconds; fastest feedback" },
                  { label: "Three times", description: "With exponential backoff, up to 14 s" },
                  { label: "Never", description: "Show the decline right away" },
                ],
              },
            ],
          },
        },
      },
      { text: "Wiring it in with your choice now." },
    ],
  },
  {
    key: "a11y",
    project: "storefront",
    branch: "cart-focus",
    title: "Fix keyboard focus in the cart drawer",
    issue: 35,
    pr: { number: 36, state: "OPEN", title: "fix(cart): keep focus inside the open drawer" },
    prompt:
      "The cart drawer lets keyboard focus escape behind it (#35). Fix the focus order and add a test.",
    turns: [
      {
        text: "Looking at the drawer component.",
        tool: { name: "bash", arguments: { command: "grep -rn 'Drawer' src/cart" } },
      },
      {
        tool: {
          name: "write",
          arguments: {
            path: "src/cart/focus-trap.ts",
            content:
              'export function trapFocus(root: HTMLElement): () => void {\n  const focusable = () => root.querySelectorAll<HTMLElement>("a, button, input, [tabindex]");\n  const onKey = (e: KeyboardEvent) => {\n    if (e.key !== "Tab") return;\n    const items = [...focusable()];\n    const first = items[0];\n    const last = items.at(-1);\n    if (e.shiftKey && document.activeElement === first) { last?.focus(); e.preventDefault(); }\n    else if (!e.shiftKey && document.activeElement === last) { first?.focus(); e.preventDefault(); }\n  };\n  root.addEventListener("keydown", onKey);\n  return () => root.removeEventListener("keydown", onKey);\n}\n',
          },
        },
      },
      {
        text: "Done, and the pull request is open.\n\n- **Focus stays in the drawer** while it is open: Tab and Shift+Tab wrap around.\n- **Escape closes it** and returns focus to the cart button.\n- **A test** walks the drawer with the keyboard.\n\nReady for review in #36.",
      },
    ],
  },
  {
    key: "pdf",
    project: "billing-api",
    branch: "invoice-pdf",
    title: "Render invoices as PDF",
    issue: 52,
    prompt: "Render invoices as PDF and attach them to the receipt email (#52).",
    turns: [
      {
        text: "Checking what the receipt email sends today.",
        tool: { name: "bash", arguments: { command: "ls src/invoices src/email" } },
      },
      {
        text: "Receipts are plain HTML. I'll render the same template to PDF and attach it.",
        tool: {
          name: "write",
          arguments: {
            path: "src/invoices/pdf.ts",
            content:
              'import { renderInvoice } from "./template";\n\nexport async function invoicePdf(invoice: Invoice): Promise<Uint8Array> {\n  const html = renderInvoice(invoice);\n  return printToPdf(html, { format: "A4", margin: "16mm" });\n}\n',
          },
        },
      },
      {
        text: "Here is the plan, and where I am in it.",
        tool: {
          name: "checklist",
          arguments: {
            items: [
              { text: "Render the receipt template to HTML", done: true },
              { text: "Print the HTML to PDF", done: true },
              { text: "Attach the PDF to the receipt email", done: false },
              { text: "Add a snapshot test of the first page", done: false },
            ],
          },
        },
      },
      { hold: true },
    ],
  },
  {
    key: "summary",
    project: "storefront",
    branch: "drawer-escape",
    title: "Close the cart drawer with Escape",
    prompt: "Close the cart drawer when the shopper presses Escape.",
    turns: [
      {
        text: "Escape handling belongs next to the focus trap, so I'll extend it.",
        tool: {
          name: "write",
          arguments: { path: "src/cart/focus-trap.ts", content: FOCUS_ESCAPE_TS },
        },
      },
      {
        text: "Escape now closes the drawer and returns focus to the cart button. Ready for a look.",
      },
    ],
  },
  {
    key: "applepay",
    project: "storefront",
    branch: "apple-pay",
    title: "Add Apple Pay to checkout",
    heldBack: true,
    prompt: "Add Apple Pay to checkout (#41).",
    turns: [
      {
        text: "Looking at how checkout takes payment today.",
        tool: { name: "bash", arguments: { command: "ls src/checkout" } },
      },
      {
        text: "I'll add Apple Pay as a second payment method next to cards.",
        tool: {
          name: "write",
          arguments: {
            path: "src/checkout/apple-pay.ts",
            content:
              'export async function payWithApplePay(order: Order): Promise<ChargeResult> {\n  const session = await createApplePaySession(order);\n  return charge(order, { method: "apple_pay", token: session.token });\n}\n',
          },
        },
      },
      { text: "Apple Pay is wired into checkout behind the `applePay` flag. Ready for review." },
    ],
  },
  {
    key: "limits",
    project: "billing-api",
    branch: "rate-limits",
    title: "Per-customer rate limits",
    pr: { number: 50, state: "MERGED", title: "feat(api): per-customer rate limits" },
    prompt: "Add per-customer rate limits to the public API (#49).",
    turns: [
      {
        text: "Merged. Each API key now gets 600 requests a minute, with `Retry-After` on a 429 and the limit in the response headers.",
      },
    ],
  },
  {
    key: "guide",
    project: "docs",
    branch: "main",
    title: "Refresh the getting-started guide",
    prompt: "Update the getting-started guide for the new CLI flags.",
    turns: [
      {
        text: "Reading the guide.",
        tool: { name: "read", arguments: { path: "guide/getting-started.md" } },
      },
      {
        text: "Updated the guide: `--profile` replaces `--env`, and the install step now uses the one-line installer. Want me to open a pull request?",
      },
    ],
  },
];

const NOT_STARTED = [
  { repository: "acme/storefront", number: 41, title: "Add Apple Pay to checkout" },
  { repository: "acme/billing-api", number: 57, title: "Export invoices as CSV" },
  { repository: "acme/docs", number: 60, title: "Document webhook retries" },
];

function storefrontFiles(): Record<string, string> {
  return {
    "README.md": "# storefront\n\nThe Acme web shop.\n",
    "package.json": '{ "name": "storefront", "private": true }\n',
    "src/checkout/checkout.ts": 'import { charge } from "../payments/client";\n',
    "src/checkout/summary.ts": "export {};\n",
    "src/payments/client.ts": "export async function charge(order) {}\n",
    "src/payments/errors.ts": "export {};\n",
    "src/cart/drawer.tsx": "export function Drawer() { return null; }\n",
  };
}

function billingFiles(): Record<string, string> {
  return {
    "README.md": "# billing-api\n\nInvoices, receipts and the public billing API.\n",
    "package.json": '{ "name": "billing-api", "private": true }\n',
    "src/invoices/template.ts": "export {};\n",
    "src/invoices/totals.ts": "export {};\n",
    "src/email/receipt.ts": "export {};\n",
    "src/email/send.ts": "export {};\n",
  };
}

function docsFiles(): Record<string, string> {
  return {
    "README.md": "# docs\n\nAcme's developer documentation.\n",
    "guide/getting-started.md":
      "# Getting started\n\nInstall the CLI, then run `acme login --env prod`.\n",
  };
}

// ---------------------------------------------------------------------------------------------

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Demo",
      GIT_AUTHOR_EMAIL: "demo@example.com",
      GIT_COMMITTER_NAME: "Demo",
      GIT_COMMITTER_EMAIL: "demo@example.com",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

function makeRepo(root: string, name: string, files: Record<string, string>): string {
  const path = join(root, "src", name);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "-q", "-b", "main"]);
  git(path, ["config", "commit.gpgsign", "false"]);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, file)), { recursive: true });
    writeFileSync(join(path, file), content);
  }
  git(path, ["add", "."]);
  git(path, ["commit", "-q", "-m", `feat: start ${name}`]);
  const history = [
    ["CHANGELOG.md", "feat: add a changelog"],
    ["CONTRIBUTING.md", "docs: explain how to contribute"],
    ["LICENSE", "chore: add the license"],
  ] as const;
  for (const [file, message] of history) {
    writeFileSync(join(path, file), `${message}\n`);
    git(path, ["add", file]);
    git(path, ["commit", "-q", "-m", message]);
  }
  git(path, ["remote", "add", "origin", `https://github.com/acme/${name}.git`]);
  // The remote names github.com, which is never contacted: a local bare copy answers for it, so
  // starting a branch from an issue can fetch like it would from the real thing.
  const remotes = join(root, "remotes");
  mkdirSync(remotes, { recursive: true });
  git(root, ["clone", "-q", "--bare", path, join(remotes, `${name}.git`)]);
  // GitHub makes the branch an issue is developed on; the demo's Not started issue has one.
  if (name === "storefront") {
    git(join(remotes, `${name}.git`), ["branch", "41-add-apple-pay-to-checkout", "main"]);
  }
  git(path, ["config", `url.file://${remotes}/.insteadOf`, "https://github.com/acme/"]);
  git(path, ["fetch", "-q", "origin"]);
  git(path, ["branch", "-q", "--set-upstream-to=origin/main", "main"]);
  return path;
}

/** The scripted model: each session's first prompt picks its turns, the assistant count the step. */
function seedOf(req: MockRequest): { seed: BranchSeed | undefined; step: number } {
  const first = req.messages.find((m) => m.role === "user");
  const firstText = typeof first?.content === "string" ? first.content : JSON.stringify(first);
  const seed = BRANCHES.find(
    (b) => firstText.includes(b.prompt.slice(0, 40)) || firstText.includes(b.title),
  );
  return { seed, step: req.messages.filter((m) => m.role === "assistant").length };
}

const ASK_ANSWER = [
  "Three things need you:",
  "",
  "- **storefront · Retry declined card payments** is waiting on your answer about retries.",
  "- **Fix keyboard focus in the cart drawer** has a pull request ready for review (#36).",
  "- **cart-focus** and **drawer-escape** both change `src/cart/focus-trap.ts`; merge one before the other moves on.",
  "",
  "Want me to queue Add Apple Pay to checkout as a task?",
].join("\n");

/** Ask PiFi's turns: read PiFi's state, then answer from it. */
function askReply(req: MockRequest): MockReply {
  if (req.lastRole === "tool") return { text: ASK_ANSWER, chunkDelayMs: 5 };
  return {
    text: "Let me look at everything that is running.",
    toolCalls: [{ name: "pifi_overview", arguments: {} }],
    chunkDelayMs: 5,
  };
}

function reply(req: MockRequest): MockReply {
  if (req.tools.includes("pifi_overview")) return askReply(req);
  const { seed, step } = seedOf(req);
  if (!seed) return { text: "Done." };
  const turn = seed.turns[Math.min(step, seed.turns.length - 1)];
  if (turn.hold) return { delayMs: 24 * 3600_000, text: "" };
  return {
    text: turn.text,
    toolCalls: turn.tool ? [{ name: turn.tool.name, arguments: turn.tool.arguments }] : undefined,
    chunkDelayMs: 5,
  };
}

/**
 * Terminal holders outlive their host agent by design, and Pi runs under them. Stop every process
 * that still has a file open under the demo's root (sockets, logs, working directories).
 */
function killHolders(root: string): void {
  let out = "";
  try {
    out = execFileSync("lsof", ["-t", "+D", root], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (err) {
    out = String((err as { stdout?: string }).stdout ?? "");
  }
  for (const pid of new Set(out.split(/\s+/).map(Number))) {
    if (pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
  }
}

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
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`demo: timed out waiting for ${label}${last ? ` (${String(last)})` : ""}`);
}

export async function startDemo(opts: { port?: number } = {}): Promise<Demo> {
  if (!existsSync(join(webDist, "index.html")))
    throw new Error("packages/web/dist is missing; run `pnpm build` first");
  const port = opts.port ?? Number(process.env.SY_DEMO_PORT ?? 7490);
  const url = `http://127.0.0.1:${port}`;
  // A short root keeps the hosts' sockets inside it, and Pi shows paths under it as `~/src/...`.
  const root = realpathSync(
    mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "sy-demo-")),
  );

  // The Git provider the coordinator reads: the catalog of acme's repositories, their issues and
  // the pull requests of the demo branches. Never the real GitHub.
  const ORG = "acme";
  const inventory = PROJECTS.map((p) => fixtureRepository(ORG, p.key));
  const prFor = (b: BranchSeed) =>
    b.pr && {
      number: b.pr.number,
      state: b.pr.state,
      url: `https://github.com/${ORG}/${b.project}/pull/${b.pr.number}`,
      headRefName: b.branch,
    };
  const issueFor = (repo: string, number: number, title: string, b?: BranchSeed): SyncedIssue => ({
    itemId: `I_${ORG}/${repo}_${number}`,
    repository: `${ORG}/${repo}`,
    number,
    title,
    url: `https://github.com/${ORG}/${repo}/issues/${number}`,
    assignees: ["you"],
    branches: b ? [b.branch] : [],
    pullRequest: (b && prFor(b)) || null,
    board: null,
    parent: null,
    subIssues: null,
  });
  const issues: SyncedIssue[] = [
    ...BRANCHES.filter((b) => b.issue && b.pr?.state !== "MERGED").map((b) =>
      issueFor(b.project, b.issue!, b.title, b),
    ),
    ...NOT_STARTED.map((n) => issueFor(n.repository.split("/")[1], n.number, n.title)),
  ];
  const HEAD = "a".repeat(40);
  const provider = new FakeRepositoryProvider(() => inventory, "github.com", "you", {
    syncIssues: () => ({ login: "you", items: issues, truncated: false }),
    repoIssuesPage: (_c, { repository }) => ({
      items: issues.filter((i) => i.repository === repository),
      nextCursor: null,
    }),
    repoIssue: (_c, { repository, number }) => {
      const issue = issues.find((i) => i.repository === repository && i.number === number);
      if (!issue) throw new Error("not found");
      return { state: "OPEN", issue };
    },
    describeIssue: () => ({ body: "", truncated: false }),
    prView: (_c, { repository, branch }): GitHubViewResult => {
      const now = new Date().toISOString();
      const b = BRANCHES.find((x) => `${ORG}/${x.project}` === repository && x.branch === branch);
      const pr = b?.pr;
      const url = pr ? `https://github.com/${repository}/pull/${pr.number}` : "";
      return {
        github: { available: true, reason: null },
        snapshot: {
          status: "ready",
          repository,
          headRepository: repository,
          branch,
          pullRequest: pr
            ? {
                nodeId: `PR_${repository}_${pr.number}`,
                number: pr.number,
                url,
                title: pr.title,
                state: pr.state,
                isDraft: false,
                headRefName: branch,
                headRefOid: HEAD,
                headRepository: repository,
                baseRefName: "main",
                mergeable: "MERGEABLE",
                mergeStateStatus: "CLEAN",
                reviewDecision: pr.state === "MERGED" ? "APPROVED" : "REVIEW_REQUIRED",
                squashMergeAllowed: true,
                mergeQueueEnabled: false,
                inMergeQueue: false,
                autoMergeEnabled: false,
              }
            : null,
          checks: pr
            ? [
                {
                  id: "b".repeat(64),
                  name: "test",
                  state: "SUCCESS",
                  bucket: "pass",
                  link: `${url}/checks`,
                  workflow: "CI",
                  event: "pull_request",
                  startedAt: "2026-01-01T00:00:00.000Z",
                  completedAt: "2026-01-01T00:03:00.000Z",
                  description: "All checks passed",
                  actionsJob: null,
                },
              ]
            : [],
          threads: [],
          checksComplete: true,
          threadsComplete: true,
          truncated: false,
          fetchedAt: now,
          attemptedAt: now,
          reason: null,
        },
      };
    },
  });

  const mock = await startMockModel([{ when: () => true, reply }]);
  const agentDir = join(root, "pi-agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        demo: {
          baseUrl: mock.url,
          api: "openai-completions",
          apiKey: "demo",
          models: [
            {
              id: "sonnet",
              name: "Sonnet",
              reasoning: true,
              input: ["text"],
              contextWindow: 200000,
              maxTokens: 8192,
              cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "demo", defaultModel: "sonnet" }),
  );
  // Pi and its tools see only this environment: none of yours (tokens, config, history).
  const keep = new Set(["PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "USER", "LOGNAME", "SHELL"]);
  const hostEnv = {
    ...Object.fromEntries(Object.keys(process.env).map((k) => [k, undefined])),
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => keep.has(k))),
    HOME: root,
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    PI_TELEMETRY: "0",
    // The demo remotes name github.com/acme/*, which must never be contacted.
    GIT_ALLOW_PROTOCOL: "file",
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
  };

  const coordinator = createCoordinator({
    dataDir: join(root, "coordinator"),
    listen: { host: "127.0.0.1", port },
    publicUrl: url,
    trustedOrigins: [url, `http://localhost:${port}`],
    webDist,
    rateLimits: false,
    setupHint: false,
    repositoryProvider: provider,
    logger: createLogger({
      level: "info",
      destination: createWriteStream(join(root, "coordinator.log")),
    }),
  });
  await coordinator.start();
  const adminToken = coordinator.adminToken;
  const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };

  // One owner-adapter directory: the question form adapter and the demo plugin's checklist.
  const adapterDir = join(root, "adapters");
  cpSync(
    join(e2eFixtures, "adapters", "ask-user-question"),
    join(adapterDir, "ask-user-question"),
    {
      recursive: true,
    },
  );
  cpSync(
    join(here, "demo-plugin", "adapters", "demo-checklist"),
    join(adapterDir, "demo-checklist"),
    { recursive: true },
  );

  const agents: { stop(): Promise<void> }[] = [];
  const hosts: Record<string, string> = {};
  for (const name of ["laptop", "build-server"]) {
    const enrollment = await api("POST", "/api/hosts/enrollments");
    const res = await fetch(`${url}/api/hosts/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: enrollment.token, name, platform: process.platform }),
    });
    if (res.status !== 201) throw new Error(`host enroll failed: ${await res.text()}`);
    const { hostId, credential } = (await res.json()) as { hostId: string; credential: string };
    hosts[name] = hostId;
    agents.push(
      await runHostAgent({
        config: { coordinatorUrl: url, hostId, credential, name },
        stateDir: join(root, `host-${name}`),
        piBin: piBin(),
        env: hostEnv,
        extraExtensions: [
          join(e2eFixtures, "ask-extension.js"),
          join(here, "demo-plugin", "extension.js"),
        ],
        ownerAdapterDir: adapterDir,
        handleSignals: false,
        terminalSessions: true,
        backoffMs: [100, 200, 500],
        logger: createLogger({
          level: "info",
          destination: createWriteStream(join(root, `host-${name}.log`)),
        }) as never,
      }),
    );
  }

  const stop = async () => {
    for (const a of agents) await a.stop().catch(() => {});
    killHolders(root);
    await coordinator.stop().catch(() => {});
    await mock.close().catch(() => {});
    if (!process.env.SY_DEMO_KEEP) rmSync(root, { recursive: true, force: true });
  };

  try {
    for (const id of Object.values(hosts))
      await waitFor("host connected", async () => {
        const h = await api("GET", `/api/hosts/${id}`);
        return (h.host ?? h).connectivity === "connected";
      });

    // Projects come from the Git provider's catalog: connect, list them, then attach a checkout.
    const { connection } = await api("POST", "/api/catalog/connections/pat", {
      token: "ghp_demo0000000000",
      selection: { owners: [ORG], repositories: [] },
    });
    await api("POST", `/api/catalog/connections/${connection.id}/refresh`);
    const listed: Json[] = await api("GET", "/api/projects");
    const projects: Record<string, string> = {};
    for (const p of PROJECTS) {
      const catalogProject = listed.find(
        (x) => x.catalog?.state === "listed" && x.catalog.externalId === `${ORG}/${p.key}`,
      );
      if (!catalogProject) throw new Error(`demo: ${ORG}/${p.key} is not in the catalog`);
      const path = makeRepo(root, p.key, p.files);
      await api("POST", `/api/projects/${catalogProject.id}/checkouts`, {
        hostId: hosts[p.host],
        path,
      });
      await api("PATCH", `/api/projects/${catalogProject.id}`, {
        name: p.key,
        defaultHostId: hosts[p.host],
      });
      projects[p.key] = catalogProject.id;
      await waitFor(`${p.key} workspace`, async () => {
        const got = await api("GET", `/api/projects/${catalogProject.id}`);
        return got.workspaces?.length > 0;
      });
    }

    const scope = await api("POST", "/api/scopes", {
      name: ORG,
      source: { connectionId: connection.id, owner: ORG, worktrees: false },
    });

    const sessions: Record<string, string> = {};
    for (const b of BRANCHES.filter((x) => !x.heldBack)) {
      const p = PROJECTS.find((x) => x.key === b.project)!;
      const opened = await api("POST", "/api/branches/open", {
        projectId: projects[b.project],
        branch: b.branch,
        hostId: hosts[p.host],
        title: b.title,
        prompt: b.prompt,
      });
      sessions[b.key] = opened.session.id;
    }
    const session = (id: string) => api("GET", `/api/sessions/${id}`);
    await waitFor("question pending", async () => {
      const list = await api("GET", `/api/interactions?sessionId=${sessions.retry}`);
      const items: Json[] = Array.isArray(list) ? list : (list.items ?? []);
      return items.some((i) => i.state === "pending");
    });
    const pdf = BRANCHES.find((b) => b.key === "pdf")!;
    await waitFor("invoice session holding", async () => {
      const held = mock.requests.some((r) => {
        const { seed, step } = seedOf(r);
        return seed === pdf && step === pdf.turns.length - 1;
      });
      return held && (await session(sessions.pdf)).runtime === "running";
    });
    for (const key of ["a11y", "limits", "guide", "summary"])
      await waitFor(`${key} idle`, async () => {
        const s = await session(sessions[key]);
        return s.runtime === "idle" && !!s.lastAssistantText;
      });
    // Pull request state reaches a workspace when its pull request is read (the web app does this
    // when you open the branch); read each branch's now, so the board and navigator show it.
    for (const b of BRANCHES.filter((x) => x.pr)) {
      const workspaceId = (await session(sessions[b.key])).workspaceId;
      await api("POST", `/api/workspaces/${workspaceId}/pr/refresh`);
      await waitFor(`${b.key} pull request`, async () => {
        const view = await api("GET", `/api/workspaces/${workspaceId}/pr`);
        return view.snapshot?.pullRequest?.state === b.pr!.state;
      });
    }
    await api("POST", `/api/scopes/${scope.id}/sync`);

    // Two branches change the same file: the Board flags it once both have settled.
    await waitFor("branch overlap", async () => {
      const { overlaps } = await api("GET", "/api/overlaps");
      return overlaps.length > 0;
    });

    // Ask PiFi has looked at all of it and answered one question.
    const overseer = await api("GET", "/api/overseer");
    await api("PUT", "/api/settings/overseer", {
      enabled: true,
      expectedRevision: overseer.revision,
    });
    const ask = await api("POST", "/api/overseer/session");
    sessions.ask = ask.sessionId;
    await api("POST", `/api/sessions/${ask.sessionId}/prompt`, {
      text: "What needs me this morning?",
    });
    await waitFor("Ask PiFi answered", async () => {
      const s = await session(ask.sessionId);
      return s.runtime === "idle" && !!s.lastAssistantText?.includes("Three things");
    });
    return { url, adminToken, root, hosts, projects, sessions, stop };
  } catch (err) {
    console.error(`[demo] setup failed; logs in ${root}`);
    process.env.SY_DEMO_KEEP = "1";
    await stop();
    throw err;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = await startDemo();
  const e = await fetch(`${demo.url}/api/devices/enrollments`, {
    method: "POST",
    headers: { authorization: `Bearer ${demo.adminToken}` },
  }).then((r) => r.json() as Promise<{ token: string }>);
  console.log(`[demo] ${demo.url} (data in ${demo.root})`);
  console.log(`[demo] admin token: ${demo.adminToken}`);
  console.log(`[demo] sessions: ${JSON.stringify(demo.sessions)}`);
  console.log(`[demo] device enrollment token: ${e.token}`);
  const done = async () => {
    await demo.stop();
    process.exit(0);
  };
  process.on("SIGINT", done);
  process.on("SIGTERM", done);
}
