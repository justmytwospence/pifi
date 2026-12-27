import type { HostCommand } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { queueKey, READ_ONLY_COMMANDS } from "../src/commands.js";

describe("queueKey", () => {
  it("serializes pushes per worktree", () => {
    expect(queueKey({ type: "workspace.push", path: "/r/.worktrees/a", branch: "a" })).toBe(
      "push:/r/.worktrees/a",
    );
  });

  it("serializes rebase and restore with the push of the same worktree", () => {
    const path = "/r/.worktrees/a";
    expect(queueKey({ type: "workspace.rebase", path, branch: "a", onto: "main" })).toBe(
      `push:${path}`,
    );
    expect(queueKey({ type: "workspace.restore", path, branch: "a", to: "a".repeat(40) })).toBe(
      `push:${path}`,
    );
  });

  it("runs image reads without a queue", () => {
    expect(queueKey({ type: "media.read", sha256: "a".repeat(64) })).toBeNull();
  });

  it("keeps answers and stop out of the prompt lane", () => {
    const prompt = queueKey({
      type: "session.prompt",
      sessionId: "ses_1",
      text: "/approvals",
      images: [],
      mode: "prompt",
      origin: "human",
      controlRevision: 1,
    });
    const answer = queueKey({
      type: "session.answer",
      sessionId: "ses_1",
      interactionId: "int_1",
      revision: 1,
      response: { kind: "cancel" },
      deviceId: "dev_1",
    });
    const abort = queueKey({ type: "session.abort", sessionId: "ses_1", clearQueue: true });
    expect(queueKey({ type: "session.stop", sessionId: "ses_1" })).toBe("control:ses_1");
    expect(queueKey({ type: "session.sleep", sessionId: "ses_1" })).toBe("control:ses_1");
    expect(prompt).toBe("session:ses_1");
    expect(answer).toBe("control:ses_1");
    expect(abort).toBe("control:ses_1");
  });

  it("routes model and command lookups to the control lane", () => {
    expect(queueKey({ type: "session.models", sessionId: "ses_1" })).toBe("control:ses_1");
    expect(queueKey({ type: "session.commands", sessionId: "ses_1" })).toBe("control:ses_1");
    expect(queueKey({ type: "session.complete", sessionId: "ses_1", text: "/m " })).toBe(
      "control:ses_1",
    );
    for (const type of [
      "session.tree",
      "session.export",
      "session.reload",
      "session.reloadAdapters",
    ] as const) {
      expect(queueKey({ type, sessionId: "ses_1" })).toBe("control:ses_1");
    }
    expect(
      queueKey({ type: "session.branch", sessionId: "ses_1", entryId: null, fork: false }),
    ).toBe("session:ses_1");
    expect(
      queueKey({
        type: "session.navigate",
        sessionId: "ses_1",
        entryId: "e1",
        summarize: false,
        instructions: null,
      }),
    ).toBe("session:ses_1");
    expect(
      queueKey({ type: "session.setModel", sessionId: "ses_1", provider: "a", modelId: "b" }),
    ).toBe("session:ses_1");
  });
});

describe("read-only and checkout lanes", () => {
  it("runs read-only commands without a queue and serializes mutations per checkout", () => {
    const run = {
      path: "/r/.worktrees/a",
      checkoutPath: "/r",
      branch: "a",
      projectId: "prj_1",
      workspaceId: "wsp_1",
    };
    const reads: HostCommand[] = [
      { type: "session.messageStatus", sessionId: "ses_1", messageIds: ["message1"] },
      {
        type: "session.classifyPolicySample",
        sessionId: "ses_1",
        nativeSessionId: "native_1",
        runtimeId: "runtime_1",
        sampleId: "sample_1",
        tool: { name: "bash", args: { command: "pwd" } },
      },
      { type: "session.adapters", sessionId: "ses_1" },
      { type: "session.devicePrompt", sessionId: "ses_1", interactionId: "int_1", revision: 1 },
      { type: "session.importable" },
      { type: "session.readNative", sessionFile: "/x.jsonl" },
      { type: "checkout.inspect", path: "/r" },
      { type: "checkout.preview", root: "/r", folderName: "repo" },
      { type: "checkout.locate", cwd: "/r/repo/.worktrees/branch" },
      { type: "workspace.discover", checkoutPath: "/r", worktreeDir: ".worktrees" },
      { type: "workspace.status", path: "/r", base: null },
      { type: "workspace.diff", path: "/r", base: null, file: null },
      { type: "workspace.log", path: "/r", base: null, limit: 50 },
      { type: "workspace.graph", path: "/r", base: null, scope: "branch", limit: 200 },
      { type: "workspace.paths", path: "/r" },
      { type: "workspace.conflicts", checkoutPath: "/r", pairs: [] },
      { type: "workspace.files", path: "/r", dir: "" },
      { type: "workspace.readFile", path: "/r", file: "a" },
      { type: "workspace.search", path: "/r", query: "a", caseSensitive: false },
      { type: "workspace.actions", target: run },
      { type: "workspace.actionStatus", target: run, runId: "r1" },
      { type: "dispatch.reconcile", dispatchKey: "k" },
      { type: "media.read", sha256: "a".repeat(64) },
      { type: "projectSettings.watch", checkouts: [{ commonDir: "/r/.git", root: "/r" }] },
      {
        type: "projectSettings.read",
        checkout: { commonDir: "/r/.git", root: "/r" },
        file: "tool-gate.json",
      },
      { type: "host.activity" },
      { type: "host.providers" },
      { type: "host.resources" },
    ];
    expect(new Set(reads.map((c) => c.type))).toEqual(READ_ONLY_COMMANDS);
    for (const c of reads) expect(queueKey(c)).toBeNull();
    // Saves in one worktree wait for each other, and for nothing slower.
    const target = { path: "/r/.worktrees/a", checkoutPath: "/r", branch: "a" };
    const save = { target, file: "x", text: "y", expectedSha256: "a".repeat(64) };
    expect(queueKey({ type: "workspace.writeFile", ...save })).toBe("file:/r/.worktrees/a");
    // A command starts in turn with its checkout's removals; stopping one never waits.
    const start = { id: "tests", digest: "a".repeat(64), requestId: "req_12345678" };
    expect(queueKey({ type: "workspace.actionStart", target: run, ...start })).toBe("checkout:/r");
    expect(queueKey({ type: "workspace.actionCancel", target: run, runId: "r1" })).toBeNull();
    expect(
      queueKey({
        type: "checkout.provision",
        root: "/r",
        folderName: "repo",
        expectedPath: "/r/repo",
        cloneUrl: "https://github.com/owner/repo.git",
        grant: { token: "fixture", expiresAt: "2100-01-01T00:00:00Z" },
      }),
    ).toBe("checkout:/r/repo");
    expect(
      queueKey({
        type: "projectSettings.write",
        checkout: { commonDir: "/r/.git", root: "/r" },
        file: "tool-gate.json",
        contentBase64: "",
        sha256: "a".repeat(64),
        expectedSha256: null,
      }),
    ).toBe("projectSettings:/r/.git");
    expect(
      queueKey({
        type: "workspace.create",
        checkoutPath: "/r",
        branch: "b",
        base: "main",
        setupCommand: null,
        worktreeDir: ".worktrees",
      }),
    ).toBe("checkout:/r");
    expect(
      queueKey({
        type: "workspace.remove",
        path: "/r/.worktrees/b",
        checkoutPath: "/r",
        base: null,
        force: { dirty: false, unmerged: false },
      }),
    ).toBe("checkout:/r");
  });
});

describe("provider sign-in commands", () => {
  it("reads providers and sign-in status without queueing, and serializes the rest", () => {
    expect(READ_ONLY_COMMANDS.has("host.providers")).toBe(true);
    expect(queueKey({ type: "host.providers" })).toBeNull();
    expect(queueKey({ type: "host.providerSignIn", op: "start", providerId: "x" })).toBe(
      "providerSignIn",
    );
    // Status and cancel never wait behind a start or an answer.
    expect(queueKey({ type: "host.providerSignIn", op: "status", flowId: "f1" })).toBeNull();
    expect(queueKey({ type: "host.providerSignIn", op: "cancel", flowId: "f1" })).toBeNull();
  });
});
