// @module-tag slow
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentChannel } from "../src/bridge/agent-channel.js";
import { registerAgentTools } from "../src/bridge/agent-tools.js";
import { loadBridgeSettings, projectConfigDir } from "../src/bridge/settings.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function scratch() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pifi-settings-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const agent = path.join(home, ".pi", "agent");
  const repo = path.join(home, "Projects", "app");
  mkdirSync(agent, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-q",
    "--no-verify",
    "--allow-empty",
    "-m",
    "chore: init",
  );
  git("worktree", "add", "-q", path.join(repo, ".worktrees", "feat"), "-b", "feat");
  const projectDir = projectConfigDir(repo, agent, home);
  mkdirSync(projectDir, { recursive: true });
  return { home, agent, repo, projectDir, worktree: path.join(repo, ".worktrees", "feat") };
}

describe("bridge settings", () => {
  it("defaults to orchestration on", () => {
    const s = scratch();
    expect(loadBridgeSettings(s.repo, s.agent, s.home)).toEqual({ orchestration: true });
  });

  it("reads the global file, then the project's on top, for a linked worktree too", () => {
    const s = scratch();
    expect(s.projectDir).toBe(path.join(s.agent, "projects", "home", "Projects", "app"));
    writeFileSync(path.join(s.agent, "pifi.json"), JSON.stringify({ orchestration: false }));
    expect(loadBridgeSettings(s.repo, s.agent, s.home).orchestration).toBe(false);
    writeFileSync(path.join(s.projectDir, "pifi.json"), JSON.stringify({ orchestration: true }));
    expect(loadBridgeSettings(s.repo, s.agent, s.home).orchestration).toBe(true);
    expect(loadBridgeSettings(s.worktree, s.agent, s.home).orchestration).toBe(true);
  });

  it("ignores invalid files and values of the wrong type", () => {
    const s = scratch();
    writeFileSync(path.join(s.agent, "pifi.json"), JSON.stringify({ orchestration: false }));
    writeFileSync(path.join(s.projectDir, "pifi.json"), "{ not json");
    expect(loadBridgeSettings(s.repo, s.agent, s.home).orchestration).toBe(false);
    writeFileSync(path.join(s.projectDir, "pifi.json"), JSON.stringify({ orchestration: "yes" }));
    expect(loadBridgeSettings(s.repo, s.agent, s.home).orchestration).toBe(false);
  });
});

describe("registerAgentTools with orchestration off", () => {
  it("leaves out the tools that start, stop and message sessions", () => {
    const channel = createAgentChannel({
      send: () => true,
      getContext: () => null,
      appendEntry: () => {},
      mode: "terminal",
      getCapabilities: () => ({
        agentTools: true,
        messageDelivery: true,
        editorDraftGuard: true,
        toolPolicy: true,
      }),
      policyRequired: false,
    });
    cleanup.push(() => channel.close());
    const names = (orchestration?: boolean) => {
      const tools: { name: string }[] = [];
      registerAgentTools(
        { registerTool: (tool: { name: string }) => tools.push(tool) },
        channel,
        "worker",
        orchestration === undefined ? {} : { orchestration },
      );
      return tools.map((t) => t.name);
    };
    expect(names(false)).toEqual([
      "pifi_create_task",
      "pifi_inbox",
      "pifi_peers",
      "pifi_read_session",
    ]);
    expect(names()).toContain("pifi_start_session");
    expect(names(true)).toContain("pifi_send");
  });
});
