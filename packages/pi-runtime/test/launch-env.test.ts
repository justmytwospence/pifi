import { afterEach, expect, it } from "vitest";
import { launchEnv } from "../src/bridge/launch-env.js";

const KEY = Symbol.for("pifi.launchEnv");
afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[KEY];
});

it("takes the launch variables out of the environment, so processes it starts do not inherit them", () => {
  const env: NodeJS.ProcessEnv = {
    PIFI_BRIDGE_SOCKET: "/tmp/b.sock",
    PIFI_POLICY_REQUIRED: "1",
    PIFI_BRIDGE_TOOLSET: "overseer",
    PIFI_CONTROL_SOCKET: "/tmp/c.sock",
    PIFI_TERMINAL_EXTENSION: "/x/pifi-terminal.js",
    HOME: "/home/me",
  };
  expect(launchEnv(env)).toEqual({
    PIFI_BRIDGE_SOCKET: "/tmp/b.sock",
    PIFI_POLICY_REQUIRED: "1",
    PIFI_BRIDGE_TOOLSET: "overseer",
    PIFI_CONTROL_SOCKET: "/tmp/c.sock",
    PIFI_TERMINAL_EXTENSION: "/x/pifi-terminal.js",
  });
  expect(env).toEqual({ HOME: "/home/me" });
});

it("keeps what the first read took for later reads in the same process, such as a reload", () => {
  const env: NodeJS.ProcessEnv = { PIFI_BRIDGE_SOCKET: "/tmp/b.sock" };
  const first = launchEnv(env);
  expect(launchEnv(env)).toBe(first);
  expect(launchEnv({ PIFI_BRIDGE_SOCKET: "/tmp/other.sock" }).PIFI_BRIDGE_SOCKET).toBe(
    "/tmp/b.sock",
  );
});
