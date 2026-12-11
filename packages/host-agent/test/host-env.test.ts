import { expect, it } from "vitest";
import { takeHostEnv } from "../src/config.js";

it("takes the enrollment secret and host.json's path out of the environment", () => {
  const env: Record<string, string | undefined> = {
    PIFI_HOST_ENROLL_SECRET: "s".repeat(40),
    PIFI_HOST_CONFIG: "/etc/pifi/host.json",
    PIFI_COORDINATOR_URL: "https://pifi.example",
    HOME: "/home/me",
  };
  expect(takeHostEnv(env)).toEqual({
    PIFI_HOST_ENROLL_SECRET: "s".repeat(40),
    PIFI_HOST_CONFIG: "/etc/pifi/host.json",
  });
  // What the host starts (Pi, tools, checks, setup commands) copies this environment.
  expect(env).toEqual({ PIFI_COORDINATOR_URL: "https://pifi.example", HOME: "/home/me" });
  // An agent restarted in the same process still enrolls and finds host.json.
  expect(takeHostEnv(env)).toEqual({
    PIFI_HOST_ENROLL_SECRET: "s".repeat(40),
    PIFI_HOST_CONFIG: "/etc/pifi/host.json",
  });
});
