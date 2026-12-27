// @module-tag slow
// @module-tag compat
// The maintained pi-plugins workflows that have no file of their own, each in a terminal session:
// web views, typed dialogs and Pi's generic dialogs, ending in the plugin's own outcome. The case
// names are the fixtures pi-plugins' surface inventory (scripts/pifi-surfaces.mjs) names.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createSocketServer, type Server as SocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { terminalSupport } from "@pifi/pi-runtime";
import type { Interaction } from "@pifi/protocol";
import { type MockScript, when } from "@pifi/test-fixtures";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  actionResponse,
  type CompatHarness,
  type CompatSession,
  commandView,
  compatSkipReason,
  expectNoUnsupportedWait,
  formOf,
  formResponse,
  nextDialog,
  notices,
  type PluginName,
  portableSuite,
  promptReload,
  selectResponse,
  startCompatHarness,
  submitDraft,
  textResponse,
  toolItem,
  uiNodes,
  viewCommand,
  waitFor,
  waitForResources,
} from "./helpers.js";

const skip =
  compatSkipReason() ??
  (!portableSuite()
    ? "suite has no remote surfaces"
    : !terminalSupport().ok
      ? "terminal support unavailable"
      : null);
const title = (name: string) => `${name}${skip ? ` (${skip})` : ""}`;

/** One terminal-session harness for a group of cases. */
function harness(options: () => Parameters<typeof startCompatHarness>[0]) {
  const box = {} as { h: CompatHarness };
  beforeAll(async () => {
    box.h = await startCompatHarness({ ...options(), terminalSessions: true });
  });
  afterAll(async () => {
    await box.h?.dispose();
  });
  return box;
}

/** Send `text` and wait for the run it starts to end. */
async function run(s: CompatSession, text: string): Promise<void> {
  const before = s.settledCount();
  await s.prompt(text);
  await s.waitSettled(before);
}

async function answer(
  s: CompatSession,
  i: Interaction,
  response: Parameters<CompatSession["answer"]>[1],
): Promise<void> {
  expect(await s.answer(i, response)).toMatchObject({ status: "answered" });
}

/** Model requests made for a user message containing `text`. */
const asked = (h: CompatHarness, text: string) =>
  h.mock.requests.filter((r) => r.lastRole === "user" && r.lastText.includes(text));

/** Every file under `dir`, concatenated. */
function contents(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"))
    .join("\n");
}

function gitRepo(cwd: string, files: Record<string, string>): void {
  // The developer's own git configuration (hooks, signing, templates) never applies to a fixture.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", env });
  git("init", "-b", "main");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  git("add", "-A");
  git(
    "-c",
    "user.name=compat",
    "-c",
    "user.email=compat@example.test",
    "commit",
    "-m",
    "chore: base",
  );
}

/** A directory of fake programs for Pi's PATH. */
function fakeBin(programs: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "pifi-compat-bin-"));
  for (const [name, source] of Object.entries(programs)) {
    const file = join(dir, name);
    writeFileSync(file, source);
    chmodSync(file, 0o755);
  }
  return { dir, path: `${dir}:${process.env.PATH ?? ""}` };
}

// ---- editor and utility surfaces ----

const echoScript: MockScript = [
  {
    when: when.userSays("show me a snippet"),
    reply: { text: "Here:\n\n```bash\necho from-the-snippet\n```\n" },
  },
];

describe.skipIf(skip !== null)(title("surfaces: history, copy and paste"), () => {
  // A host clipboard program that runs is a failure: the client copies with its own clipboard.
  const marker = join(tmpdir(), `pifi-compat-clipboard-${process.pid}`);
  const clipboard = `#!/bin/sh\ncat > "${marker}"\n`;
  let bin: ReturnType<typeof fakeBin> | undefined;
  const box = harness(() => {
    bin = fakeBin({ pbcopy: clipboard, "wl-copy": clipboard, xclip: clipboard, xsel: clipboard });
    return {
      plugins: ["pi-history-search", "pi-copy"],
      script: echoScript,
      env: { PATH: bin.path },
    };
  });
  afterAll(() => {
    if (bin) rmSync(bin.dir, { recursive: true, force: true });
    rmSync(marker, { force: true });
  });

  it("searches history and inserts the picked prompt into the draft", async () => {
    const h = box.h;
    const prompt = "zebra recall prompt";
    const s = await h.startLaunchedSession();
    await run(s, prompt);

    const seen = new Set<string>();
    const sent = s.prompt("/history-search");
    const query = await nextDialog(s, seen, "history query");
    await answer(s, query, textResponse(query, "zebra"));
    const results = await nextDialog(s, seen, "history results");
    await answer(s, results, selectResponse(results, /zebra recall/));
    const full = await nextDialog(s, seen, "picked prompt");
    expect(JSON.stringify(full.presentation)).toContain(prompt);
    await answer(s, full, actionResponse(full, "Add to draft"));
    await sent;
    // The pick is only a draft until the user sends it.
    expect(asked(h, prompt)).toHaveLength(1);
    await submitDraft(h, s);
    expect(asked(h, prompt)).toHaveLength(2);
    expectNoUnsupportedWait(s);

    // Another session never sees this one's prompts.
    const other = await h.startSession();
    await run(other, "unrelated question");
    const otherSeen = new Set<string>();
    const second = other.prompt("/history-search");
    const blank = await nextDialog(other, otherSeen, "second history query");
    await answer(other, blank, textResponse(blank, ""));
    const only = await nextDialog(other, otherSeen, "second history results");
    expect(JSON.stringify(only.presentation)).not.toContain("zebra");
    await answer(other, only, { kind: "cancel" });
    await second;
  }, 120000);

  it("copies a piece of the transcript without touching the host clipboard", async () => {
    const h = box.h;
    const snippet = "echo from-the-snippet";
    const s = await h.startLaunchedSession();
    await run(s, "show me a snippet");

    const seen = new Set<string>();
    const sent = s.prompt("/yank");
    const pick = async () => {
      const query = await nextDialog(s, seen, "yank query");
      await answer(s, query, formResponse(query, { query: "from-the-snippet", list: "all" }));
      const results = await nextDialog(s, seen, "yank results");
      await answer(s, results, selectResponse(results, /from-the-snippet/));
      const full = await nextDialog(s, seen, "picked piece");
      // The whole text reaches the client, which copies it itself.
      expect(uiNodes(full.presentation)).toContainEqual(
        expect.objectContaining({ t: "code", text: expect.stringContaining(snippet) }),
      );
      return full;
    };
    const first = await pick();
    await answer(s, first, actionResponse(first, "Pick another"));
    const second = await pick();
    await answer(s, second, actionResponse(second, "Add to draft"));
    await sent;
    await submitDraft(h, s);
    expect(existsSync(marker)).toBe(false);
    expect(asked(h, snippet)).toHaveLength(1);
    expectNoUnsupportedWait(s);
  }, 120000);

  it("unwraps pasted text through editor dialogs", async () => {
    const h = box.h;
    const s = await h.startLaunchedSession();
    const seen = new Set<string>();
    const sent = s.prompt("/paste-unwrap");
    const paste = await nextDialog(s, seen, "paste editor");
    await answer(s, paste, textResponse(paste, "alpha beta\ngamma delta"));
    const preview = await nextDialog(s, seen, "unwrapped preview");
    const field = formOf(preview).fields[0]!;
    expect(field).toMatchObject({ kind: "text", prefill: "alpha beta gamma delta" });
    await answer(s, preview, formResponse(preview));
    await sent;
    // Accepting only drafts the text: nothing is sent, and no run starts, until Enter.
    expect(asked(h, "alpha beta gamma delta")).toHaveLength(0);
    await submitDraft(h, s);
    expect(asked(h, "alpha beta gamma delta")).toHaveLength(1);
    expectNoUnsupportedWait(s);
  }, 90000);
});

const longScript: MockScript = [
  {
    when: when.userSays("print a long list"),
    reply: {
      toolCalls: [
        {
          name: "bash",
          arguments: { command: 'for i in $(seq 1 200); do echo "cc-line-$i"; done' },
        },
      ],
    },
  },
  { when: when.toolResult("bash"), reply: { text: "printed" } },
];

describe.skipIf(skip !== null)(title("surfaces: rendering, files and drafts"), () => {
  const box = harness(() => ({
    plugins: ["pi-cc-render", "pi-vim", "pi-stash"],
    script: longScript,
  }));

  it("changes display settings from typed controls", async () => {
    const h = box.h;
    const s = await h.startSession();
    const file = join(h.pi.agentDir, "pi-cc-render.json");
    const read = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
    const before = read();
    const seen = new Set<string>();
    const sent = s.prompt("/ccstyle");
    const sections = await nextDialog(s, seen, "settings sections");
    const actions = uiNodes(sections.presentation).flatMap((n) =>
      n.t === "actions" ? n.actions : [],
    );
    expect(actions.at(-1)?.label).toBe("Done");
    await answer(s, sections, { kind: "action", actionId: actions[0]!.id });
    const form = await nextDialog(s, seen, "section settings");
    const change = formOf(form).fields.flatMap((f) => {
      if (f.kind !== "select") return [];
      const other = f.options.find((o) => o.value !== (f.initial ?? f.options[0]?.value));
      return other ? [[f.name, other.value] as const] : [];
    })[0];
    expect(change, JSON.stringify(form.presentation)).toBeDefined();
    await answer(s, form, formResponse(form, Object.fromEntries([change!])));
    const again = await nextDialog(s, seen, "sections again");
    await answer(s, again, actionResponse(again, "Done"));
    await sent;
    await waitFor(() => read() !== before, 15000, "settings written");
    expectNoUnsupportedWait(s);
  }, 90000);

  it("shows a truncated result in full in the transcript", async () => {
    const s = await box.h.startSession();
    await run(s, "print a long list");
    const tool = JSON.stringify(toolItem(s, "bash"));
    expect(tool).toContain("cc-line-1\\n");
    expect(tool).toContain("cc-line-100");
    expect(tool).toContain("cc-line-200");
    expectNoUnsupportedWait(s);
  }, 90000);

  it("completes a file mention from the composer", async () => {
    const h = box.h;
    mkdirSync(join(h.pi.cwd, "notes"), { recursive: true });
    writeFileSync(join(h.pi.cwd, "notes", "handoff-plan.md"), "notes\n");
    const s = await h.startLaunchedSession();
    // The editor's file picker, by its command: project files only, into the draft. (Pi's own `@`
    // completion stays in the terminal: `session.complete` answers command arguments only.)
    const seen = new Set<string>();
    const sent = s.prompt("/insert-file");
    const query = await nextDialog(s, seen, "file query");
    await answer(s, query, textResponse(query, "handoff"));
    const files = await nextDialog(s, seen, "file results");
    await answer(s, files, selectResponse(files, /handoff-plan/));
    await sent;
    expect(asked(h, "notes/handoff-plan.md")).toHaveLength(0);
    await submitDraft(h, s);
    expect(asked(h, "@notes/handoff-plan.md")).toHaveLength(1);
    expectNoUnsupportedWait(s);
  }, 90000);

  it("stashes and restores a draft", async () => {
    const h = box.h;
    const s = await h.startSession();
    const draft = "a draft worth keeping";
    const act = (actionId: string, payload: unknown) =>
      h.coord.ok({
        type: "session.adapterAction",
        sessionId: s.id,
        adapterId: "stash",
        actionId,
        payload,
      });
    const tracker = () =>
      s.panels().find((p) => p.adapterId === "stash" && p.contribution?.id === "stash");
    await act("push", { draft });
    await waitFor(() => JSON.stringify(tracker() ?? null).includes(draft), 15000, "stashed row");
    // Load puts the text into the client's composer and takes it out of the stash.
    const rows = uiNodes(tracker()!.node!).flatMap((n) => (n.t === "rows" ? n.rows : []));
    const load = rows[0]!.actions![0]!;
    expect(load).toMatchObject({ label: "Load", insert: draft });
    await act(load.id, null);
    await waitFor(() => tracker() === undefined, 15000, "stash emptied");
    expectNoUnsupportedWait(s);
  }, 90000);
});

// ---- shell handoff ----

// Appends, so a second run would show.
const HANDOFF = "echo handoff-ran >> handoff.txt";
const handoffScript: MockScript = [
  {
    when: when.userSays("offer a shell handoff"),
    reply: { toolCalls: [{ name: "offer_terminal", arguments: { command: HANDOFF } }] },
  },
  { when: when.toolResult("offer_terminal"), reply: { text: "offered" } },
];

describe.skipIf(skip !== null)(title("surfaces: shell handoff"), () => {
  const box = harness(() => ({
    plugins: ["pi-next-prompt", "pi-interactive-shell"],
    script: handoffScript,
  }));

  it("reviews a shell handoff and runs it only from the terminal", async () => {
    const h = box.h;
    const s = await h.startLaunchedSession();
    const file = join(h.pi.cwd, "handoff.txt");
    await run(s, "offer a shell handoff");
    expect(s.toolEnds("offer_terminal").at(-1)?.isError).toBe(false);
    const offer = () =>
      s
        .panels()
        .map((p) => p.contribution?.suggestion)
        .find((suggestion) => suggestion?.text === `!i ${HANDOFF}`);
    await waitFor(() => offer()?.accept !== undefined, 15000, "the command as a suggestion");
    // Offering and reviewing run nothing.
    expect(existsSync(file)).toBe(false);
    // Only the user's two steps in the terminal run it, each with the offer's one-use signal.
    const accept = offer()!.accept!;
    s.terminal.write(accept);
    await waitFor(() => offer()?.submit !== undefined, 15000, "the command in Pi's editor");
    const submit = offer()!.submit!;
    expect(offer()?.accept).toBeUndefined();
    const spent = s.uiRequests.length;
    s.terminal.write(accept);
    await waitFor(
      () => notices(s, spent).includes("no longer offered"),
      15000,
      "a spent accept signal refused",
    );
    expect(existsSync(file)).toBe(false);
    const before = s.settledCount();
    s.terminal.write(submit);
    await waitFor(() => existsSync(file), 30000, "the handoff to run");
    // An accepted `!i` command continues the task by itself once it exits.
    await s.waitSettled(before);
    const replayed = s.uiRequests.length;
    s.terminal.write(submit);
    await waitFor(
      () => notices(s, replayed).includes("no longer offered"),
      15000,
      "a spent submit signal refused",
    );
    // The command's terminal closes by itself, and Pi records its exit for the next request.
    await waitForResources(h, s, (now) => now.pendingDialogs === 0, "the terminal handed back");
    await run(s, "after the handoff");
    const [next] = asked(h, "after the handoff");
    expect(JSON.stringify(next?.body)).toContain("interactive command exited with code 0");
    expect(readFileSync(file, "utf8")).toBe("handoff-ran\n");
    expect(
      h.mock.requests.filter((r) => r.lastText.includes("interactive command succeeded")),
    ).toHaveLength(1);
    expectNoUnsupportedWait(s);
  }, 120000);
});

// ---- private sign-in ----

const USER_CODE = "WDJB-MJHT";
const ACCESS_TOKEN = "compat-access-token";
/** The plugin offers a link only on the authorization server's own host. Never opened. */
const VERIFICATION_URI = "https://127.0.0.1:1/device";

/** An OAuth server for the device grant, on localhost, approving when the test says so. */
async function deviceServer() {
  const state = { approved: false, polls: 0, origin: "" };
  const server: HttpServer = createHttpServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const path = req.url ?? "";
    req.resume();
    if (path.startsWith("/.well-known/oauth-protected-resource"))
      return reply(200, {
        resource: `${state.origin}/mcp`,
        authorization_servers: [state.origin],
      });
    if (path.startsWith("/.well-known/oauth-authorization-server"))
      return reply(200, {
        issuer: state.origin,
        device_authorization_endpoint: `${state.origin}/device`,
        token_endpoint: `${state.origin}/token`,
      });
    if (path === "/device")
      return reply(200, {
        device_code: "compat-device-code",
        user_code: USER_CODE,
        verification_uri: VERIFICATION_URI,
        expires_in: 600,
        interval: 1,
      });
    if (path === "/token") {
      state.polls++;
      return state.approved
        ? reply(200, { access_token: ACCESS_TOKEN, token_type: "Bearer" })
        : reply(400, { error: "authorization_pending" });
    }
    reply(401, { error: "unauthorized" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  state.origin = `http://127.0.0.1:${address.port}`;
  return { state, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe.skipIf(skip !== null)(title("surfaces: device sign-in"), () => {
  let auth: Awaited<ReturnType<typeof deviceServer>>;
  let h: CompatHarness;
  beforeAll(async () => {
    auth = await deviceServer();
    h = await startCompatHarness({
      plugins: ["pi-mcp-device-login"],
      script: [],
      terminalSessions: true,
      agentFiles: {
        "mcp.json": JSON.stringify({
          mcpServers: {
            compat: { url: `${auth.state.origin}/mcp`, oauth: { clientId: "compat-client" } },
          },
        }),
      },
    });
  });
  afterAll(async () => {
    await h?.dispose();
    await auth?.close();
  });

  async function begin(s: CompatSession) {
    const sent = s.prompt("/mcp-code compat");
    const card = await nextDialog(s, new Set(), "device sign-in", (i) => i.devicePrompt === true);
    const read = () =>
      h.coord.command({
        type: "session.devicePrompt",
        sessionId: s.id,
        interactionId: card.id,
        revision: card.revision,
      });
    return { sent, card, read };
  }

  it("signs in to an MCP server with a mock device authorization", async () => {
    // Cancel first: polling stops and nothing is stored.
    const cancelled = await h.startSession();
    const first = await begin(cancelled);
    await answer(cancelled, first.card, { kind: "cancel" });
    await first.sent;
    const polls = auth.state.polls;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(auth.state.polls).toBeLessThanOrEqual(polls + 1);
    expect(contents(h.pi.agentDir)).not.toContain(ACCESS_TOKEN);
    expect(await first.read()).toMatchObject({ ok: false, error: { code: "conflict" } });

    const s = await h.startSession();
    const second = await begin(s);
    // The private card is registered before the terminal UI, ahead of device discovery.
    await expect.poll(second.read, { timeout: 15000 }).toMatchObject({
      ok: true,
      result: {
        verificationUri: VERIFICATION_URI,
        userCode: USER_CODE,
        expiresAt: expect.any(String),
      },
    });
    // The code is read on demand only; no event, card or transcript item carries it.
    expect(JSON.stringify(h.coord.events)).not.toContain(USER_CODE);
    auth.state.approved = true;
    await second.sent;
    await waitFor(
      () => contents(h.pi.agentDir).includes(ACCESS_TOKEN),
      30000,
      "the plugin to store the token",
    );
    await waitFor(
      () => s.latestInteractions().every((i) => i.state !== "pending"),
      15000,
      "sign-in card closed",
    );
    expect(await second.read()).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(JSON.stringify(h.coord.events)).not.toContain(ACCESS_TOKEN);
    expectNoUnsupportedWait(s);
  }, 120000);
});

// ---- project and review ----

const reviewScript: MockScript = [
  {
    when: when.userSays("change the file"),
    reply: {
      toolCalls: [
        {
          name: "write",
          arguments: { path: "tracked.txt", content: "base\nchanged by the agent\n" },
        },
      ],
    },
  },
  { when: when.toolResult("write"), reply: { text: "changed" } },
];

describe.skipIf(skip !== null)(title("surfaces: review and usage views"), () => {
  const box = harness(() => ({
    plugins: ["pi-diff-review", "pi-context", "pi-trends"],
    script: reviewScript,
  }));
  beforeAll(() => {
    gitRepo(box.h.pi.cwd, { "tracked.txt": "base\n" });
  });

  it("opens diff scopes from the web view", async () => {
    const s = await box.h.startSession();
    await run(s, "change the file");
    const view = await commandView(s, "/diff");
    expect(JSON.stringify(view.body)).toContain("+changed by the agent");
    const turn = await commandView(s, viewCommand(view, "Last turn"));
    expect(turn.title).toMatch(/turn/i);
    expect(JSON.stringify(turn.body)).toContain("+changed by the agent");
    const staged = await commandView(s, "/diff staged").catch((error: Error) => error);
    // Nothing is staged: a view that says so, or the plugin's own refusal.
    expect(JSON.stringify(staged, ["title", "body", "message"])).not.toContain("changed by");
    expectNoUnsupportedWait(s);
  }, 90000);

  it("opens context detail from the web view", async () => {
    const s = await box.h.startSession();
    await run(s, "say hello");
    const view = await commandView(s, "/context");
    expect(view.title).toBe("Context");
    const detail = await commandView(s, viewCommand(view, "System prompt"));
    expect(detail.title).toBe("Context: System prompt");
    expect(JSON.stringify(detail.body)).toContain('"code"');
    expect((await commandView(s, viewCommand(detail, "Overview"))).title).toBe("Context");
    expectNoUnsupportedWait(s);
  }, 90000);

  it("opens trends from the web view", async () => {
    const s = await box.h.startSession();
    await run(s, "say hello");
    const view = await commandView(s, "/trends");
    const call = await commandView(s, viewCommand(view, /^Call /));
    expect(call.title).toMatch(/^Trends: call /);
    expect(JSON.stringify(call.body)).toContain("mock-1");
    const from = s.uiRequests.length;
    await s.prompt(viewCommand(view, "Widget on"));
    await waitFor(
      () =>
        s.uiRequests
          .slice(from)
          .some((r) => r.method === "setWidget" && r.widgetLines?.join("").includes("ctx")),
      15000,
      "trends widget",
    );
    await s.prompt(viewCommand(view, "Widget off"));
    expectNoUnsupportedWait(s);
  }, 90000);
});

const GH = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/gh.log", JSON.stringify(args) + "\\n");
const out = (value) => process.stdout.write(JSON.stringify(value));
if (args[0] === "issue" && args[1] === "list")
  out([{ number: 7, title: "Fix the flaky thing", milestone: null }]);
else if (args[0] === "repo")
  out({ nameWithOwner: "compat/repo", defaultBranchRef: { name: "main" }, rebaseMergeAllowed: true,
    mergeCommitAllowed: true, squashMergeAllowed: true });
else if (args[0] === "api" && args.join(" ").includes("i7:"))
  out({ data: { repository: { i7: { id: "I_7", number: 7, title: "Fix the flaky thing", url: "https://github.test/7",
    body: "", state: "OPEN", status: null, linkedBranches: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] } } } } });
else process.exit(1);
`;

describe.skipIf(skip !== null)(title("surfaces: issues"), () => {
  let bin: ReturnType<typeof fakeBin>;
  const box = harness(() => {
    bin = fakeBin({ gh: GH });
    return { plugins: ["pi-issues"], script: [], env: { PATH: bin.path } };
  });
  beforeAll(() => {
    gitRepo(box.h.pi.cwd, { "tracked.txt": "base\n" });
  });
  afterAll(() => {
    if (bin) rmSync(bin.dir, { recursive: true, force: true });
  });

  it("picks an issue and starts it once", async () => {
    const h = box.h;
    const s = await h.startSession();
    const view = await commandView(s, "/issue");
    expect(JSON.stringify(view.body)).toContain("Fix the flaky thing");
    const sent = s.prompt(viewCommand(view, /^#7 /));
    const branch = await nextDialog(s, new Set(), "branch name");
    const before = s.settledCount();
    await answer(s, branch, textResponse(branch, "fix-flaky"));
    await sent;
    await s.waitSettled(before);
    // The plugin's own handler ran once: one start message, one fetch of the issue.
    expect(asked(h, "fix-flaky")).toHaveLength(1);
    const calls = readFileSync(join(bin.dir, "gh.log"), "utf8").trim().split("\n");
    expect(calls.filter((c) => c.includes("i7:"))).toHaveLength(1);
    expect(existsSync(join(h.pi.cwd, ".worktrees"))).toBe(false);
    expectNoUnsupportedWait(s);
  }, 90000);
});

/** Just enough of Herdr's socket API for pi-herdr to find its pane, recording every call. */
function fakeHerdr() {
  const dir = mkdtempSync(join(tmpdir(), "pfh-"));
  const socketPath = join(dir, "s");
  const calls: { method: string; params: any }[] = [];
  const pane = { pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", terminal_id: "term1" };
  const open = new Set<import("node:net").Socket>();
  const server: SocketServer = createSocketServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const request = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        calls.push({ method: request.method, params: request.params });
        const result = /^pane\.(current|get)$/.test(request.method)
          ? { pane }
          : request.method === "tab.create"
            ? { tab: { tab_id: "w1:t2" }, root_pane: { ...pane, pane_id: "w1:p2" } }
            : {};
        socket.write(`${JSON.stringify({ id: request.id, result })}\n`);
      }
    });
  });
  server.listen(socketPath);
  return {
    calls,
    env: { HERDR_ENV: "1", HERDR_SOCKET_PATH: socketPath, HERDR_PANE_ID: pane.pane_id },
    async close() {
      for (const socket of open) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const treeScript: MockScript = [
  { when: when.userSays("first branch point"), reply: { text: "first answer" } },
  { when: when.userSays("second branch point"), reply: { text: "second answer" } },
];

describe.skipIf(skip !== null)(title("surfaces: herdr"), () => {
  let herdr: ReturnType<typeof fakeHerdr>;
  let h: CompatHarness;
  beforeAll(async () => {
    herdr = fakeHerdr();
    h = await startCompatHarness({
      plugins: ["pi-herdr"],
      script: treeScript,
      terminalSessions: true,
      env: herdr.env,
    });
  });
  afterAll(async () => {
    await h?.dispose();
    await herdr?.close();
  });

  it("lists Herdr children from the web view", async () => {
    const s = await h.startSession();
    const view = await commandView(s, "/children");
    expect(view.title).toBe("Herdr children");
    expect(JSON.stringify(view.body)).toContain("No herdr children");
    expectNoUnsupportedWait(s);
  }, 90000);

  it("forks from a picked tree entry", async () => {
    const s = await h.startSession();
    await run(s, "first branch point");
    await run(s, "second branch point");
    const sent = s.prompt("/tree-fork");
    const card = await nextDialog(s, new Set(), "fork points");
    const entry = formOf(card).fields.find((f) => f.name === "entry");
    expect(JSON.stringify(entry)).toContain("first answer");
    const value =
      entry?.kind === "select"
        ? entry.options.find((o) => o.label.includes("first answer"))?.value
        : undefined;
    const destination = formOf(card).fields.find((f) => f.name === "destination");
    const tab = destination?.kind === "select" ? destination.options[0]?.value : undefined;
    await answer(
      s,
      card,
      formResponse(card, { entry: value, destination: tab, title: "compat fork" }),
    );
    await sent;
    await waitFor(
      () => herdr.calls.some((c) => c.method === "tab.create" && c.params.label === "compat fork"),
      30000,
      "the fork's tab",
    );
    expect(herdr.calls.filter((c) => c.method === "tab.create")).toHaveLength(1);
    expectNoUnsupportedWait(s);
  }, 120000);
});

// ---- generic dialogs and plain commands ----

describe.skipIf(skip !== null)(title("surfaces: compaction planning"), () => {
  const box = harness(() => ({
    plugins: ["pi-compact-plan"],
    script: [
      { when: when.userSays("work on zebra"), reply: { text: "working" } },
      {
        when: when.always(),
        reply: {
          text: JSON.stringify({
            draft: "Keep the zebra details",
            questions: [
              {
                question: "Keep the logs?",
                header: "Logs",
                options: [
                  { label: "Yes", description: "keep" },
                  { label: "No", description: "drop" },
                ],
              },
            ],
          }),
        },
      },
    ],
  }));

  it("plans a compaction through generic dialogs", async () => {
    const s = await box.h.startSession();
    await run(s, "work on zebra");
    const seen = new Set<string>();
    const sent = s.prompt("/compact-plan");
    const question = await nextDialog(s, seen, "planning question");
    expect(question.adapterId).toBeNull();
    await answer(s, question, selectResponse(question, /^Yes/));
    const review = await nextDialog(s, seen, "focus review", (i) =>
      JSON.stringify(i.presentation).includes("Compact and stop"),
    );
    await answer(s, review, selectResponse(review, /^Cancel$/));
    await sent;
    expect(s.piEvents.some((e) => e.type === "compaction_start")).toBe(false);
    expectNoUnsupportedWait(s);
  }, 90000);
});

const DIALOG_PLUGINS: PluginName[] = [
  "pi-sidebar",
  "pi-cache-guard",
  "pi-model-families",
  "pi-system1",
  "pi-rewind",
  "pi-ship",
];

describe.skipIf(skip !== null)(title("surfaces: maintained commands' dialogs"), () => {
  const box = harness(() => ({ plugins: DIALOG_PLUGINS, script: [] }));
  // `/families` asks only about a family its table does not know: configure a model of one.
  beforeAll(() => {
    const file = join(box.h.pi.agentDir, "models.json");
    const models = JSON.parse(readFileSync(file, "utf8"));
    models.providers["google-ai-ultra"] = {
      ...models.providers.mock,
      models: [{ ...models.providers.mock.models[0], id: "gemini-99-zircon", name: "Zircon" }],
    };
    writeFileSync(file, JSON.stringify(models));
  });

  it("answers the generic dialogs of maintained commands", async () => {
    const s = await box.h.startSession();
    await run(s, "say hello");
    const seen = new Set<string>();
    const pending = () =>
      s.latestInteractions().find((i) => i.state === "pending" && !seen.has(i.id));
    /** Run a command, dismissing each dialog it opens until none follows. */
    const dismiss = async (command: string) => {
      const sent = s.prompt(command);
      const dialogs: string[] = [];
      for (;;) {
        try {
          await waitFor(() => pending() !== undefined, 4000, command);
        } catch {
          break;
        }
        const card = pending()!;
        seen.add(card.id);
        expect(card.adapterId, command).toBeNull();
        await answer(s, card, { kind: "cancel" });
        dialogs.push(JSON.stringify([card.title, card.presentation]));
      }
      await sent;
      return dialogs;
    };
    for (const [command, shows] of [
      ["/families", "Zircon"],
      ["/system1", "Current: "],
      // Bare `/cache-guard` is a status report; this is its settings dialog.
      ["/cache-guard system1", "/system1 to manage"],
    ] as const)
      expect((await dismiss(command))[0], command).toContain(shows);
    for (const command of ["/sidebar", "/rewind-undo", "/ship"]) await dismiss(command);
    expectNoUnsupportedWait(s);
    await run(s, "still here");
  }, 150000);
});

const SLASH_PLUGINS: PluginName[] = [
  "pi-cc-render",
  "pi-clear-screen",
  "pi-mermaid",
  "pi-model-waterfall",
  "pi-next-prompt",
  "pi-pressure",
  "pi-prose-width",
  "pi-recap",
  "pi-reload-all",
  // `/crew` exists only inside Herdr.
  "pi-herdr",
];

describe.skipIf(skip !== null)(title("surfaces: maintained slash commands"), () => {
  let herdr: ReturnType<typeof fakeHerdr>;
  const box = harness(() => {
    herdr = fakeHerdr();
    return { plugins: SLASH_PLUGINS, script: [], env: herdr.env };
  });
  afterAll(async () => {
    await herdr?.close();
  });

  it("runs maintained slash commands from the composer without an unsupported wait", async () => {
    const h = box.h;
    const s = await h.startSession();
    await run(s, "say hello");
    const listed = await h.coord.ok({ type: "session.commands", sessionId: s.id });
    const names = listed.commands.map((c: { name: string }) => c.name);
    const commands = [
      "splash",
      "mermaid",
      "waterfall",
      "next-prompt status",
      "pressure details",
      "prose-width",
      "recap",
      "crew",
      // This machine only: a test never signals another one.
      "reload-all --local",
      "reload-when-idle",
    ];
    for (const command of commands) {
      expect(names, command).toContain(command.split(" ")[0]);
      // A reload replaces the runtime some time after its receipt; nothing can be sent meanwhile.
      if (command.startsWith("reload-")) await promptReload(h, s, `/${command}`);
      else await s.prompt(`/${command}`);
      // The command did not leave the session waiting on anything.
      await run(s, `after ${command}`);
      expect(
        s.latestInteractions().filter((i) => i.state === "pending"),
        command,
      ).toEqual([]);
      expectNoUnsupportedWait(s);
    }
    // These two replace or end the runtime, so each gets a session of its own.
    for (const command of ["clear", "exit"]) {
      const one = await h.startSession();
      await run(one, `before ${command}`);
      await one.prompt(`/${command}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(one.latestInteractions().filter((i) => i.state === "pending")).toEqual([]);
      expectNoUnsupportedWait(one);
    }
  }, 180000);
});

// ---- what PiFi does not claim, and what survives a missing piece ----

/** A third party's custom component: PiFi cannot invent controls for it. */
const THIRD_PARTY = `export default function (pi) {
  pi.registerCommand("third-party-panel", {
    description: "A terminal-only panel",
    handler: async (_args, ctx) => {
      await ctx.ui.custom((_tui, _theme, _keys, done) => ({
        render: () => ["Third-party panel: esc closes"],
        invalidate() {},
        handleInput: () => done(undefined),
      }));
    },
  });
}
`;

describe.skipIf(skip !== null)(title("surfaces: unclaimed and missing pieces"), () => {
  const box = harness(() => ({
    plugins: [],
    script: [],
    agentFiles: { "extensions/third-party.js": THIRD_PARTY },
  }));

  it("keeps a raw third-party component a local-only wait", async () => {
    const s = await box.h.startLaunchedSession();
    await s.prompt("/third-party-panel");
    await waitFor(
      () => s.latestInteractions().some((i) => i.source.kind === "unsupported_custom"),
      30000,
      "local-only wait",
    );
    expect(s.latestInteractions().filter((i) => i.state === "pending")).toEqual([]);
    s.terminal.write("x");
    await waitFor(
      () => s.latestInteractions().some((i) => i.resolution?.by === "terminal"),
      15000,
      "terminal resolution",
    );
  }, 90000);

  it("loses only a missing plugin's commands, not the session", async () => {
    const h = box.h;
    const s = await h.startSession();
    const listed = await h.coord.ok({ type: "session.commands", sessionId: s.id });
    const names = listed.commands.map((c: { name: string }) => c.name);
    expect(names).toContain("third-party-panel");
    expect(names).not.toContain("history-search");
    await run(s, "say hello");
    expectNoUnsupportedWait(s);
  }, 90000);
});

describe.skipIf(skip !== null)(title("surfaces: typed dialogs without adapters"), () => {
  let h: CompatHarness;
  beforeAll(async () => {
    h = await startCompatHarness({
      plugins: ["pi-ask-user-question"],
      script: [
        {
          when: when.userSays("ask me"),
          reply: {
            toolCalls: [
              {
                name: "ask_user_question",
                arguments: {
                  questions: [
                    {
                      question: "Which fruit?",
                      header: "Fruit",
                      options: [
                        { label: "Apple", description: "Red" },
                        { label: "Banana", description: "Yellow" },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
        { when: when.toolResult("ask_user_question"), reply: { text: "thanks" } },
      ],
      terminalSessions: true,
      writableSuite: true,
    });
  });
  afterAll(async () => {
    await h?.dispose();
  });

  it("answers a typed dialog when the suite ships no adapter for it", async () => {
    const manifest = join(h.suiteDir, "package.json");
    const json = JSON.parse(readFileSync(manifest, "utf8"));
    json.pifi.adapter = [];
    writeFileSync(manifest, JSON.stringify(json));
    const s = await h.startSession();
    const before = s.settledCount();
    await s.prompt("please ask me");
    const card = await nextDialog(s, new Set(), "questionnaire without adapter");
    expect(card.adapterId).toBeNull();
    await answer(s, card, formResponse(card, { q0: "Banana" }));
    await s.waitSettled(before);
    expect(s.toolEnds("ask_user_question").at(-1)?.result?.details?.answers).toMatchObject([
      { answer: "Banana" },
    ]);
    expectNoUnsupportedWait(s);
  }, 90000);
});
