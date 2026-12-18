import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { clientPair } from "../src/commands/client.js";
import { clientsBind, clientsList, resolveClientRef } from "../src/commands/clients.js";
import { main } from "../src/main.js";
import { stubFetch, testCtx } from "./helpers.js";

const conn = { coordinator: "http://coord", credential: "cred" };
const T = "2026-11-02T10:00:00.000Z";
const SCOPE = {
  id: "viw_1",
  name: "work",
  mode: "all",
  projectIds: null,
  hostIds: null,
  sessionIds: [],
  source: null,
  createdAt: T,
  updatedAt: T,
};
const term = (id: string, over: Record<string, unknown> = {}) => {
  const [, kind, name, machine] = /^(\w+):(.+)@(.+)$/.exec(id)!;
  return {
    id,
    kind,
    name,
    machine,
    deviceId: "dev_1",
    hostId: null,
    mirror: "none",
    scopeId: null,
    bindingSetAt: T,
    shows: [],
    lastSeenAt: T,
    createdAt: T,
    ...over,
  };
};

describe("resolveClientRef", () => {
  const known = [term("herdr:vo@mac"), term("herdr:vo@nuc"), term("tmux:work@nuc")] as never[];
  it("takes ids, kind:name on this machine, and unique names", () => {
    expect(resolveClientRef("herdr:x@y", known, "mac")).toBe("herdr:x@y");
    expect(resolveClientRef("tmux:new", known, "mac")).toBe("tmux:new@mac");
    expect(resolveClientRef("vo", known, "mac")).toBe("herdr:vo@mac");
    expect(resolveClientRef("work", known, "mac")).toBe("tmux:work@nuc");
    expect(() => resolveClientRef("vo", known, "other")).toThrow(/several/);
    expect(() => resolveClientRef("nope", known, "mac")).toThrow(/Unknown client/);
  });
  it("resolves a kind other than herdr and tmux", () => {
    expect(resolveClientRef("zellij:main", known, "mac")).toBe("zellij:main@mac");
    expect(resolveClientRef("zellij:main@nuc", known, "mac")).toBe("zellij:main@nuc");
  });
});

describe("clients bind and list", () => {
  it("records a scope by id and prints what it mirrors", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/scopes": () => [SCOPE],
      "GET /api/clients": () => [term("herdr:default@mac")],
      "PUT /api/clients/herdr%3Adefault%40mac/binding": (c) =>
        term("herdr:default@mac", c.body as object),
    });
    const ctx = testCtx(fetch);
    await clientsBind(ctx, "herdr:default@mac", { ...conn, scope: "work" });
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_1",
    });
    expect(ctx.lines).toEqual(["herdr:default@mac mirrors scope work"]);
  });

  it("--view still selects a scope", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/scopes": () => [SCOPE],
      "GET /api/clients": () => [term("herdr:default@mac")],
      "PUT /api/clients/herdr%3Adefault%40mac/binding": (c) =>
        term("herdr:default@mac", c.body as object),
    });
    const ctx = testCtx(fetch);
    const code = await main(
      [
        "node",
        "pifi",
        "terminals",
        "bind",
        "herdr:default@mac",
        "--view",
        "work",
        "--coordinator",
        "http://c",
        "--credential",
        "t",
      ],
      ctx,
    );
    expect(code).toBe(0);
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_1",
    });
    expect(ctx.errors).toEqual([
      '"pifi terminals" is now "pifi clients"; the old name will be removed',
    ]);
    expect(ctx.lines).toEqual(["herdr:default@mac mirrors scope work"]);
  });

  it("needs exactly one of --scope, --all and --none", async () => {
    const { fetch } = stubFetch({});
    await expect(
      clientsBind(testCtx(fetch), "herdr:a@b", { ...conn, all: true, none: true }),
    ).rejects.toThrow(/Choose one/);
  });

  it("lists clients with their binding and daemon", async () => {
    const seen = new Date().toISOString();
    const { fetch } = stubFetch({
      "GET /api/scopes": () => [SCOPE],
      "GET /api/clients": () => [
        term("herdr:default@mac", { mirror: "all", shows: ["ses_1", "ses_2"], lastSeenAt: seen }),
        term("tmux:work@nuc", { mirror: "scope", scopeId: "viw_1" }),
        term("herdr:new@mac", { bindingSetAt: null }),
      ],
    });
    const ctx = testCtx(fetch);
    await clientsList(ctx, conn);
    expect(ctx.lines[1]).toMatch(/^herdr:default@mac +everything +2 +seen /);
    expect(ctx.lines[2]).toMatch(/^tmux:work@nuc +scope work +0 +not running$/);
    expect(ctx.lines[3]).toMatch(/nothing \(not recorded\)/);
  });
});

describe("clients bind --project", () => {
  const PROJECT = { id: "prj_1", name: "pifi" };
  const ONE = { ...SCOPE, id: "viw_2", name: "pifi only", projectIds: ["prj_1"] };
  const bindRoutes = (scopes: object[], extra: Record<string, (c: any) => unknown> = {}) => ({
    "GET /api/projects": () => [PROJECT, { id: "prj_2", name: "other" }],
    "GET /api/scopes": () => scopes,
    "GET /api/clients": () => [term("zellij:pifi@mac", { bindingSetAt: null })],
    "PUT /api/clients/zellij%3Apifi%40mac/binding": (c: any) =>
      term("zellij:pifi@mac", c.body as object),
    ...extra,
  });

  it("bind --project reuses the one-project scope", async () => {
    const { fetch, calls } = stubFetch(
      bindRoutes([
        SCOPE,
        // Not just the project: two projects, pinned only, one host, or fed by GitHub.
        { ...SCOPE, id: "viw_3", name: "two", projectIds: ["prj_1", "prj_2"] },
        { ...SCOPE, id: "viw_4", name: "pins", mode: "pinned", projectIds: ["prj_1"] },
        { ...SCOPE, id: "viw_5", name: "nuc", projectIds: ["prj_1"], hostIds: ["hst_1"] },
        { ...SCOPE, id: "viw_6", name: "gh", projectIds: ["prj_1"], source: { owner: "x" } },
        ONE,
      ]),
    );
    const ctx = testCtx(fetch);
    await clientsBind(ctx, "zellij:pifi@mac", { ...conn, project: "pifi" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_2",
    });
    expect(ctx.lines).toEqual(["zellij:pifi@mac mirrors scope pifi only"]);
  });

  it("creates it when missing", async () => {
    const scopes: object[] = [SCOPE];
    const { fetch, calls } = stubFetch(
      bindRoutes(scopes, {
        "POST /api/scopes": (c: any) => {
          const created = { ...SCOPE, id: "viw_9", ...(c.body as object) };
          scopes.push(created);
          return { status: 201, body: created };
        },
      }),
    );
    const ctx = testCtx(fetch);
    await clientsBind(ctx, "zellij:pifi@mac", { ...conn, project: "PiFi" });
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      name: "pifi",
      projectIds: ["prj_1"],
    });
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_9",
    });
    expect(ctx.lines).toEqual(["zellij:pifi@mac mirrors scope pifi"]);
    // --project is one of the choices, not an addition.
    await expect(
      clientsBind(testCtx(fetch), "zellij:pifi@mac", { ...conn, project: "pifi", all: true }),
    ).rejects.toThrow(/Choose one/);
  });

  it("--if-unbound leaves a recorded binding", async () => {
    const { fetch, calls } = stubFetch({
      ...bindRoutes([SCOPE]),
      "GET /api/clients": () => [term("zellij:pifi@mac", { mirror: "all" })],
    });
    const ctx = testCtx(fetch);
    await clientsBind(ctx, "zellij:pifi@mac", { ...conn, project: "pifi", ifUnbound: true });
    // Nothing looked up, created or recorded.
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/clients"]);
    expect(ctx.lines).toEqual(["zellij:pifi@mac already has a binding; left as it is"]);

    // A client without a recorded binding (or not known yet) is bound.
    const fresh = stubFetch(bindRoutes([SCOPE, ONE]));
    const c2 = testCtx(fresh.fetch);
    await main(
      [
        "node",
        "pifi",
        "clients",
        "bind",
        "zellij:pifi@mac",
        "--project",
        "pifi",
        "--if-unbound",
        "--coordinator",
        "http://c",
        "--credential",
        "t",
      ],
      c2,
    );
    expect(fresh.calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_2",
    });
  });

  it("pair takes --project and --if-unbound", async () => {
    const id = `zellij:pifi@${hostname()}`;
    const { fetch, calls } = stubFetch({
      "GET /api/projects": () => [{ id: "prj_1", name: "pifi" }],
      "GET /api/scopes": () => [ONE],
      "GET /api/clients": () => [],
      [`PUT /api/clients/${encodeURIComponent(id)}/binding`]: (c) => term(id, c.body as object),
    });
    const ctx = testCtx(fetch);
    ctx.env.XDG_CONFIG_HOME = join(ctx.dir, "config");
    await clientPair(ctx, "zellij", { ...conn, session: "pifi", project: "pifi", ifUnbound: true });
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      mirror: "scope",
      scopeId: "viw_2",
    });
    expect(ctx.lines).toContain(`${id} mirrors scope pifi only`);
  });
});

describe("pair", () => {
  it("writes how to run pifi, and records the scope with the coordinator", async () => {
    const id = `herdr:vo@${hostname()}`;
    const { fetch, calls } = stubFetch({
      "GET /api/scopes": () => [SCOPE],
      [`PUT /api/clients/${encodeURIComponent(id)}/binding`]: (c) => term(id, c.body as object),
    });
    const ctx = testCtx(fetch, { XDG_CONFIG_HOME: "" });
    ctx.env.XDG_CONFIG_HOME = join(ctx.dir, "config");
    await clientPair(ctx, "herdr", { ...conn, session: "vo", scope: "work", cli: "node x.js" });
    const file = readFileSync(join(ctx.dir, "config", "pifi-herdr", "vo.env"), "utf8");
    expect(file).toBe('PIFI_CLI="node x.js"\n');
    expect(calls.at(-2)!.body).toEqual({ mirror: "scope", scopeId: "viw_1" });
    expect(ctx.lines).toContain(`${id} mirrors scope work`);
  });

  it("without a binding only says how to choose one", async () => {
    const { fetch, calls } = stubFetch({});
    const ctx = testCtx(fetch);
    ctx.env.XDG_CONFIG_HOME = join(ctx.dir, "config");
    await clientPair(ctx, "herdr", { session: "x" });
    expect(calls).toEqual([]);
    expect(ctx.lines.join("\n")).toMatch(/mirrors nothing until you choose/);
  });
});
