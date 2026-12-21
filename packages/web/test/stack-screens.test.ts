import { describe, expect, it } from "vitest";
import { navLayout } from "../src/app/navigation";
import { screenChain } from "../src/app/stack/screens";

const dflt = navLayout(undefined, undefined); // code, board, attention, ask in the bar
const tasksInBar = navLayout(["tasks", "code", "board", "settings"], 4);
const keys = (p: string, nav = dflt) => screenChain(p, nav).map((r) => r.key);
const paths = (p: string, nav = dflt) => screenChain(p, nav).map((r) => r.path);

describe("screenChain", () => {
  it("tab roots", () => {
    expect(keys("/code")).toEqual(["code"]);
    expect(keys("/board")).toEqual(["board"]);
    expect(keys("/attention")).toEqual(["attention"]);
    expect(keys("/ask")).toEqual(["ask"]);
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
    // Under More when Sessions is not in the bar.
    expect(
      keys("/code/external/h/r/w", navLayout(["board", "attention", "ask", "tasks"], 4)),
    ).toEqual(["more", "code", "external:h/r/w"]);
  });
  it("puts destinations outside the bar under More", () => {
    expect(keys("/tasks")).toEqual(["more", "tasks"]);
    expect(keys("/tasks/t1")).toEqual(["more", "tasks", "task:t1"]);
    expect(keys("/queue")).toEqual(["more", "queue"]);
    expect(keys("/tasks", tasksInBar)).toEqual(["tasks"]);
    expect(keys("/tasks/t1", tasksInBar)).toEqual(["tasks", "task:t1"]);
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
    expect(keys("/settings", tasksInBar)).toEqual(["settings"]);
  });
  it("anything else is its own screen", () => {
    expect(keys("/nowhere/x")).toEqual(["/nowhere/x"]);
  });
});
