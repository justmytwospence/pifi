// @module-tag slow
import { join } from "node:path";
import { SESSION_SLEEP_FEATURE, WORKSPACE_LANDED_FEATURE } from "@pifi/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { HOST_FEATURES } from "../src/link.js";
import { silentLogger } from "../src/logger.js";
import { type HostAgentHandle, runHostAgent } from "../src/main.js";
import { FakeCoordinator, tempDir } from "./helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** The hello a host agent started as `pifi host run` sends. */
async function hello() {
  const coord = await FakeCoordinator.start();
  const state = tempDir();
  let agent: HostAgentHandle | undefined;
  cleanups.push(async () => {
    await agent?.stop({ terminals: "stop" }).catch(() => {});
    await coord.close();
    state.cleanup();
  });
  agent = await runHostAgent({
    config: { coordinatorUrl: coord.url, hostId: "hst_test", credential: "secret", name: "test" },
    configPath: join(state.path, "host.json"),
    stateDir: state.path,
    env: { PI_CODING_AGENT_DIR: join(state.path, "no-pi") },
    ownerAdapterDir: join(state.path, "owner-adapters"),
    handleSignals: false,
    backoffMs: [50, 100, 200],
    terminalSessions: false,
    reportActivity: false,
    logger: silentLogger(),
  });
  await coord.waitUntil(() => coord.hellos.length > 0, 10_000, "host hello");
  return coord.hellos[0]!;
}

describe("host hello", () => {
  it("advertises every host feature the coordinator gates commands on", async () => {
    const { features } = await hello();
    // Without it the coordinator never removes a landed worktree on this host.
    expect(features).toContain(WORKSPACE_LANDED_FEATURE);
    // Without it the coordinator never puts an idle session to sleep on this host.
    expect(features).toContain(SESSION_SLEEP_FEATURE);
    expect(HOST_FEATURES).toContain(SESSION_SLEEP_FEATURE);
    expect([...HOST_FEATURES].filter((f) => !features?.includes(f))).toEqual([]);
  });
});
