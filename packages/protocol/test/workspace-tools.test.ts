import { describe, expect, it } from "vitest";
import {
  HostCommand,
  HostResources,
  hostToolFeature,
  WORKSPACE_ACTIONS_FEATURE,
  WORKSPACE_SEARCH_FEATURE,
  WorkspaceActionRun,
  WorkspaceActionStartBody,
  WorkspaceSearchBody,
  WorkspaceSearchResult,
  WorkspaceWriteBody,
} from "../src/index.js";

const SHA = "a".repeat(64);
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

describe("hostToolFeature", () => {
  it("names the feature a tool command needs, and nothing for the others", () => {
    expect(hostToolFeature("workspace.search")).toBe(WORKSPACE_SEARCH_FEATURE);
    expect(hostToolFeature("workspace.actionCancel")).toBe(WORKSPACE_ACTIONS_FEATURE);
    expect(hostToolFeature("workspace.readFile")).toBeNull();
    expect(hostToolFeature("toString")).toBeNull();
  });
});

describe("search", () => {
  it("takes one line of text", () => {
    expect(WorkspaceSearchBody.parse({ query: "-e x" })).toEqual({
      query: "-e x",
      caseSensitive: false,
    });
    for (const query of ["", "  ", "a\nb", "a\0b", "x".repeat(257)])
      expect(ok(WorkspaceSearchBody, { query })).toBe(false);
  });

  it("does not let a request name a path or a flag", () => {
    expect(ok(WorkspaceSearchBody, { query: "x", path: "/etc" })).toBe(false);
    expect(ok(WorkspaceSearchBody, { query: "x", args: ["--pre", "sh"] })).toBe(false);
  });

  it("bounds an answer", () => {
    const line = { path: "a", line: 1, text: "x", ranges: [[0, 1]] };
    expect(ok(WorkspaceSearchResult, { lines: [line], truncated: false })).toBe(true);
    expect(ok(WorkspaceSearchResult, { lines: Array(201).fill(line), truncated: true })).toBe(
      false,
    );
    const long = { ...line, text: "x".repeat(301) };
    expect(ok(WorkspaceSearchResult, { lines: [long], truncated: false })).toBe(false);
  });
});

describe("save", () => {
  const body = { file: "a.ts", text: "x", expectedSha256: SHA };
  it("needs the version it started from and names no root", () => {
    expect(ok(WorkspaceWriteBody, body)).toBe(true);
    expect(ok(WorkspaceWriteBody, { ...body, expectedSha256: null })).toBe(false);
    expect(ok(WorkspaceWriteBody, { ...body, root: "/" })).toBe(false);
    expect(ok(WorkspaceWriteBody, { ...body, text: "x".repeat(1024 * 1024 + 1) })).toBe(false);
  });
});

describe("named commands", () => {
  const start = { id: "tests", digest: SHA, requestId: "req_12345678" };
  it("start by id and confirmation only", () => {
    expect(ok(WorkspaceActionStartBody, start)).toBe(true);
    for (const extra of [{ command: "rm -rf /" }, { env: { A: "1" } }, { args: ["x"] }])
      expect(ok(WorkspaceActionStartBody, { ...start, ...extra })).toBe(false);
    expect(ok(WorkspaceActionStartBody, { ...start, id: "../x" })).toBe(false);
    const target = {
      path: "/r",
      checkoutPath: "/r",
      branch: "main",
      projectId: "prj_1",
      workspaceId: "wsp_1",
    };
    const command = { type: "workspace.actionStart", target, ...start };
    expect(ok(HostCommand, command)).toBe(true);
    expect(ok(HostCommand, { ...command, command: "ls" })).toBe(false);
  });

  it("bound what a run reports", () => {
    const run = {
      runId: "r1",
      id: "tests",
      state: "succeeded",
      startedAt: 1,
      endedAt: 2,
      exitCode: 0,
      tail: "ok",
    };
    expect(ok(WorkspaceActionRun, run)).toBe(true);
    expect(ok(WorkspaceActionRun, { ...run, tail: "x".repeat(16 * 1024 + 1) })).toBe(false);
    expect(ok(WorkspaceActionRun, { ...run, command: "ls" })).toBe(false);
  });
});

describe("resources", () => {
  it("say what is unknown instead of zero, and nothing about paths", () => {
    const sample = {
      sampledAt: 1,
      cpuPct: null,
      cores: 8,
      totalMem: 1,
      freeMem: 1,
      totalDisk: null,
      availableDisk: null,
    };
    expect(ok(HostResources, sample)).toBe(true);
    expect(ok(HostResources, { ...sample, cpuPct: 101 })).toBe(false);
    expect(ok(HostResources, { ...sample, volume: "/home/me" })).toBe(false);
  });
});
