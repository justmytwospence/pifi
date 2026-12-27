import { describe, expect, it } from "vitest";
import { navLayout } from "../src/app/navigation";
import { screenChain } from "../src/app/stack/screens";

const dflt = navLayout();
const keys = (p: string) => screenChain(p, dflt).map((r) => r.key);
const paths = (p: string) => screenChain(p, dflt).map((r) => r.path);

describe("screenChain", () => {
  it("tab roots", () => {
    expect(keys("/code")).toEqual(["code"]);
    expect(keys("/projects")).toEqual(["projects"]);
    expect(keys("/board")).toEqual(["more", "board"]);
    expect(keys("/attention")).toEqual(["more", "attention"]);
    expect(keys("/ask")).toEqual(["more", "ask"]);
    expect(keys("/more")).toEqual(["more"]);
    expect(keys("/code/")).toEqual(["code"]);
  });
  it("pushes a session on Sessions", () => {
    expect(screenChain("/code/ses_1", dflt)).toEqual([
      { key: "code", path: "/code" },
      { key: "session:ses_1", path: "/code/ses_1" },
    ]);
  });
  it("pushes another runtime's session on Sessions, and nothing else under /code/external", () => {
    expect(screenChain("/code/external/hst_1/roam/ws_1", dflt)).toEqual([
      { key: "code", path: "/code" },
      { key: "external:hst_1/roam/ws_1", path: "/code/external/hst_1/roam/ws_1" },
    ]);
    expect(keys("/code/external/hst_1/roam")).toEqual(["/code/external/hst_1/roam"]);
  });
  it("stacks a project and its worktree on Projects, keeping ids encoded", () => {
    expect(screenChain("/projects/a%2Fb/worktrees/w%201", dflt)).toEqual([
      { key: "projects", path: "/projects" },
      { key: "project:a/b", path: "/projects/a%2Fb" },
      { key: "worktree:w 1", path: "/projects/a%2Fb/worktrees/w%201" },
    ]);
    expect(keys("/projects/p1")).toEqual(["projects", "project:p1"]);
  });
  it("puts destinations outside the bar under More", () => {
    expect(keys("/tasks")).toEqual(["more", "tasks"]);
    expect(keys("/tasks/t1")).toEqual(["more", "tasks", "task:t1"]);
    expect(keys("/queue")).toEqual(["more", "queue"]);
  });
  it("automation pages switch in place, details push", () => {
    expect(paths("/automations/activity")).toEqual(["/more", "/automations/activity"]);
    expect(keys("/automations/batches")).toEqual(["more", "automations"]);
    expect(keys("/automations/batches/s1")).toEqual(["more", "automations", "batch:s1"]);
    expect(paths("/automations/batches/s1")[1]).toBe("/automations/batches");
    expect(keys("/automations/new")).toEqual(["more", "automations", "automation:new"]);
  });
  it("time pages are one screen", () => {
    expect(paths("/time/timeline")).toEqual(["/more", "/time/timeline"]);
  });
  it("settings sections and their pages", () => {
    expect(keys("/settings")).toEqual(["more", "settings"]);
    expect(keys("/settings/device")).toEqual(["more", "settings", "settings:device"]);
    expect(keys("/settings/hosts/h1")).toEqual([
      "more",
      "settings",
      "settings:hosts",
      "settings:hosts/h1",
    ]);
    expect(keys("/settings/projects/connect/pat")).toEqual([
      "more",
      "settings",
      "settings:projects",
      "settings:projects/connect/pat",
    ]);
  });
  it("anything else is its own screen", () => {
    expect(keys("/nowhere/x")).toEqual(["/nowhere/x"]);
  });
});
