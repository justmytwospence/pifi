// @module-tag slow
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { MockReply } from "@pifi/test-fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { Integration, sleep, waitFor } from "./harness.js";

function call(name: string, args: Record<string, unknown>): MockReply {
  return { toolCalls: [{ name, arguments: args }] };
}

function bashResults(env: Integration, sessionId: string) {
  const file = env.session(sessionId).nativeHandle!.sessionFile!;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(
      (entry) =>
        entry.type === "message" &&
        entry.message?.role === "toolResult" &&
        entry.message.toolName === "bash",
    )
    .map((entry) => entry.message);
}

/**
 * A deploy restarts the coordinator while sessions work. A protected session's tool calls wait
 * on the coordinator through the policy hook, which fails closed after 30 seconds of silence;
 * a channel that was connected and is reconnecting is waited for longer, so the turn's next
 * tool call is evaluated and runs once the coordinator is back.
 */
describe("coordinator restart mid-turn", { timeout: 180_000 }, () => {
  let env: Integration;
  afterEach(async () => {
    await env?.dispose();
  });

  it("evaluates and runs the turn's next tool call after a restart longer than 30s", async () => {
    env = await Integration.create({
      script: [
        {
          when: () => true,
          reply: (req) => {
            if (req.lastRole === "user" && req.lastText.includes("RESTART_TURN"))
              return call("bash", { command: "sleep 4; echo first-step" });
            if (req.lastToolName === "bash" && req.lastText.includes("first-step"))
              return call("bash", {
                command: "echo second-step > restart-marker.txt; echo second-step",
              });
            return { text: "Both steps ran." };
          },
        },
      ],
    });
    const marker = join(env.repo!.path, "restart-marker.txt");
    const session = await env.createSession("admin", "RESTART_TURN");
    const evaluations = () =>
      env.c.store.db
        .prepare("SELECT COUNT(*) AS n FROM policy_evaluations WHERE session_id = ?")
        .get(session.id) as { n: number };
    await waitFor(() => evaluations().n >= 1, "first bash call evaluated");
    expect(env.session(session.id).bridge?.policyState).toBe("active");

    // The first call is running (sleep 4); its successor reaches the hook with no coordinator.
    await env.stopCoordinator();
    await sleep(36_000);
    expect(existsSync(marker)).toBe(false);
    await env.startCoordinator();
    await env.waitHostConnected();

    await waitFor(() => existsSync(marker), "second bash ran after the restart", 60_000);
    await env.waitSession(session.id, (s) => s.runtime === "idle", "turn settled");
    const results = bashResults(env, session.id);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.isError)).toEqual([false, false]);
    expect(readFileSync(marker, "utf8")).toBe("second-step\n");
    expect(evaluations().n).toBeGreaterThanOrEqual(2);
  });

  it("survives a deploy: coordinator and host agent restart while the next call waits", async () => {
    env = await Integration.create({
      terminalSessions: true,
      script: [
        {
          when: () => true,
          reply: (req) => {
            if (req.lastRole === "user" && req.lastText.includes("DEPLOY_TURN"))
              return call("bash", { command: "sleep 3; echo first-step" });
            if (req.lastToolName === "bash" && req.lastText.includes("first-step"))
              return call("bash", {
                command: "echo second-step > deploy-marker.txt; echo second-step",
              });
            return { text: "Both steps ran." };
          },
        },
      ],
    });
    const marker = join(env.repo!.path, "deploy-marker.txt");
    const session = await env.createSession("admin", "DEPLOY_TURN");
    const evaluations = () =>
      env.c.store.db
        .prepare("SELECT COUNT(*) AS n FROM policy_evaluations WHERE session_id = ?")
        .get(session.id) as { n: number };
    await waitFor(() => evaluations().n >= 1, "first bash call evaluated");
    const before = env.session(session.id).bridge!;
    expect(before.policyState).toBe("active");

    // A deploy: the coordinator goes, the next call reaches the policy hook and waits on it,
    // then the host agent restarts too (Pi keeps running in its terminal holder).
    await env.stopCoordinator();
    await sleep(6_000);
    await env.agent!.stop({ terminals: "detach" });
    await sleep(2_000);
    expect(existsSync(marker)).toBe(false);
    await env.startCoordinator();
    await env.startAgent({ terminalSessions: true });

    await waitFor(() => existsSync(marker), "second bash ran after the deploy", 90_000).catch(
      (error: Error) => {
        // Say what the turn did instead: the session's bridge state, what the model was asked,
        // what the host was told, and the transcript.
        const s = env.session(session.id);
        const lines = readFileSync(s.nativeHandle!.sessionFile!, "utf8")
          .split("\n")
          .map((line) => line.slice(0, 300));
        const asked = (env.mock?.requests ?? []).map(
          (r) => `${r.lastRole}|${r.lastToolName ?? ""}|${String(r.lastText ?? "").slice(0, 60)}`,
        );
        const told = env.hostCommands.map((c) => c.type).slice(-40);
        throw new Error(
          [
            error.message,
            `SESSION ${JSON.stringify({ runtime: s.runtime, bridge: s.bridge })}`,
            `MODEL REQUESTS ${JSON.stringify(asked)}`,
            `HOST COMMANDS ${JSON.stringify(told)}`,
            "TRANSCRIPT",
            ...lines,
          ].join("\n"),
        );
      },
    );
    await env.waitSession(session.id, (s) => s.runtime === "idle", "turn settled", 60_000);
    const results = bashResults(env, session.id);
    expect(results.map((r) => r.isError)).toEqual([false, false]);
    // The same Pi, reattached under a new controller, carried the call through.
    const after = env.session(session.id).bridge!;
    expect(after.runtimeId).toBe(before.runtimeId);
    expect(after.controllerEpoch).not.toBe(before.controllerEpoch);
  });
});
