import { describe, expect, it } from "vitest";
import { projectsDelivery } from "../src/commands/projects.js";
import { PROJECT, stubFetch, testCtx } from "./helpers.js";

const conn = { coordinator: "http://coord", credential: "cred" };

describe("projects delivery", () => {
  it("patches only the given settings", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/projects": () => [PROJECT],
      "PATCH /api/projects/prj_1": (c) => ({ ...PROJECT, delivery: c.body }),
    });
    const ctx = testCtx(fetch);
    await projectsDelivery(ctx, "alpha", { ...conn, ceiling: "pr" });
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/api/projects/prj_1",
      body: { delivery: { ceiling: "pr" } },
    });
    expect(ctx.lines).toEqual(["Updated unattended work for Alpha"]);
  });

  it("prints the profile without flags", async () => {
    const { fetch } = stubFetch({ "GET /api/projects": () => [PROJECT] });
    const ctx = testCtx(fetch);
    await projectsDelivery(ctx, "prj_1", conn);
    expect(ctx.lines[0]).toBe("ceiling: commit");
    expect(ctx.lines).toContain("draft: yes");
  });
});
