import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/main.js";
import { stubFetch, testCtx } from "./helpers.js";

const conn = ["--coordinator", "http://coord", "--credential", "cred"];
const run = (ctx: ReturnType<typeof testCtx>, ...args: string[]) =>
  main(["node", "pifi", "config", ...args], ctx);

function setup(fetch: Parameters<typeof testCtx>[0] = stubFetch({}).fetch) {
  const ctx = testCtx(fetch, {});
  const write = (name: string, text: string) => {
    const file = join(ctx.dir, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  return { ctx, write };
}

describe("pifi config check", () => {
  it("accepts a file", async () => {
    const { ctx, write } = setup();
    const f = write("pifi.yaml", "version: 1\n");
    expect(await run(ctx, "check", f)).toBe(0);
    expect(ctx.lines).toEqual(["OK (1 file)"]);
  });

  it("accepts a folder, defaulting to PIFI_CONFIG", async () => {
    const { ctx, write } = setup();
    write("conf/a.yaml", "version: 1\nhosts:\n  nuc: {}\n");
    write("conf/b.yml", "version: 1\nprofiles:\n  fast: {}\n");
    ctx.env.PIFI_CONFIG = join(ctx.dir, "conf");
    expect(await run(ctx, "check")).toBe(0);
    expect(ctx.lines).toEqual(["OK (2 files)"]);
  });

  it("reports a schema error as file:line: message", async () => {
    const { ctx, write } = setup();
    const f = write("pifi.yaml", "version: 1\nbogus: true\n");
    expect(await run(ctx, "check", f)).toBe(1);
    expect(ctx.lines).toEqual([]);
    expect(ctx.errors).toHaveLength(1);
    expect(ctx.errors[0]).toContain(`${f}:`);
    expect(ctx.errors[0]).toMatch(/pifi\.yaml:\d+: .*bogus/);
  });

  it("reports a missing variable", async () => {
    const { ctx, write } = setup();
    const f = write("pifi.yaml", "version: 1\nserver:\n  publicUrl: ${NOPE_URL}\n");
    expect(await run(ctx, "check", f)).toBe(1);
    expect(ctx.errors[0]).toMatch(/pifi\.yaml:\d+: .*NOPE_URL/);
  });

  it("reports a duplicate across two files", async () => {
    const { ctx, write } = setup();
    write("conf/a.yaml", "version: 1\nhosts:\n  nuc: {}\n");
    write("conf/b.yaml", "version: 1\nhosts:\n  nuc: {}\n");
    expect(await run(ctx, "check", join(ctx.dir, "conf"))).toBe(1);
    expect(ctx.errors[0]).toMatch(/\.yaml:\d+: .*nuc/);
  });

  it("reports a secret set both as X and X_FILE", async () => {
    const { ctx, write } = setup();
    const f = write("pifi.yaml", "version: 1\n");
    const secret = write("secret", "s3cret\n");
    ctx.env.PIFI_OIDC_CLIENT_SECRET = "a";
    ctx.env.PIFI_OIDC_CLIENT_SECRET_FILE = secret;
    expect(await run(ctx, "check", f)).toBe(1);
    expect(ctx.errors[0]).toMatch(/PIFI_OIDC_CLIENT_SECRET/);
  });

  it("needs a path or PIFI_CONFIG", async () => {
    const { ctx } = setup();
    expect(await run(ctx, "check")).toBe(1);
    expect(ctx.errors[0]).toMatch(/PIFI_CONFIG/);
  });
});

const STATUS = {
  source: "/etc/pifi.yaml",
  state: "error",
  appliedAt: "2026-11-02T10:00:00.000Z",
  hash: "abc",
  error: { message: "bad value", file: "/etc/pifi.yaml", line: 4 },
  warnings: ["careful"],
  restartNeeded: true,
  managed: {
    automations: ["a", "b"],
    scopes: [],
    profiles: ["p"],
    rules: [],
    projects: { "o/r": [] },
    hosts: {},
    settings: { automations: [] },
  },
  env: {},
};

describe("pifi config status, reload, export", () => {
  it("prints the status", async () => {
    const { fetch } = stubFetch({ "GET /api/config": () => STATUS });
    const ctx = testCtx(fetch);
    expect(await run(ctx, "status", ...conn)).toBe(0);
    const text = ctx.lines.join("\n");
    expect(text).toContain("Source: /etc/pifi.yaml");
    expect(text).toContain("State: error");
    expect(text).toContain("Restart needed: yes");
    expect(text).toContain("Error: /etc/pifi.yaml:4: bad value");
    expect(text).toContain("Warning: careful");
    expect(text).toContain(
      "2 automations, 0 scopes, 1 profiles, 0 rules, 1 projects, 0 hosts, 1 settings sections",
    );
  });

  it("reloads with a POST", async () => {
    const { fetch, calls } = stubFetch({
      "POST /api/config/reload": () => ({ ...STATUS, state: "ok", error: null }),
    });
    const ctx = testCtx(fetch);
    expect(await run(ctx, "reload", ...conn)).toBe(0);
    expect(calls[0]?.method).toBe("POST");
    expect(ctx.lines).toContain("State: ok");
  });

  it("exports the YAML as received", async () => {
    const urls: string[] = [];
    const ctx = testCtx(async (input) => {
      urls.push(String(input));
      return new Response("version: 1\nhosts: {}\n", { headers: { "content-type": "text/yaml" } });
    });
    expect(await run(ctx, "export", "--kind", "host", "--id", "nuc", ...conn)).toBe(0);
    expect(urls[0]).toBe("http://coord/api/config/export?kind=host&id=nuc");
    expect(ctx.lines).toEqual(["version: 1\nhosts: {}"]);
  });

  it("exports without a filter and reports an error", async () => {
    const ctx = testCtx(async (input) =>
      String(input).endsWith("export")
        ? new Response("version: 1\n")
        : new Response("{}", { status: 500 }),
    );
    expect(await run(ctx, "export", ...conn)).toBe(0);
    const bad = testCtx(
      async () =>
        new Response(JSON.stringify({ error: { code: "bad_request", message: "no such host" } }), {
          status: 400,
        }),
    );
    expect(await run(bad, "export", "--kind", "host", "--id", "x", ...conn)).toBe(1);
    expect(bad.errors[0]).toContain("no such host");
  });
});

describe("pifi config plan", () => {
  it("sends the files and prints what would change", async () => {
    const { fetch, calls } = stubFetch({
      "POST /api/config/plan": () => ({
        ok: true,
        error: null,
        changes: ['create automation "x"', "update project o/r (delivery.base)"],
        warnings: ['Host "h" is not enrolled (yet)'],
      }),
    });
    const { ctx, write } = setup(fetch);
    write("conf/a.yaml", "version: 1\nhosts:\n  nuc: {}\n");
    write("conf/b.yml", "version: 1\nprofiles:\n  fast: {}\n");
    write("conf/notes.txt", "ignored");
    expect(await run(ctx, "plan", join(ctx.dir, "conf"), ...conn)).toBe(0);
    expect(ctx.lines).toEqual([
      'create automation "x"',
      "update project o/r (delivery.base)",
      'Warning: Host "h" is not enrolled (yet)',
    ]);
    const sent = calls[0]?.body as { files: Array<{ file: string; text: string }> };
    expect(sent.files.map((f) => f.file.split("/").pop())).toEqual(["a.yaml", "b.yml"]);
    expect(sent.files[0]?.text).toContain("nuc");
  });

  it("says when nothing would change, and fails on an error", async () => {
    const none = setup(
      stubFetch({
        "POST /api/config/plan": () => ({ ok: true, error: null, changes: [], warnings: [] }),
      }).fetch,
    );
    const f = none.write("pifi.yaml", "version: 1\n");
    expect(await run(none.ctx, "plan", f, ...conn)).toBe(0);
    expect(none.ctx.lines).toEqual(["No changes"]);
    const bad = setup(
      stubFetch({
        "POST /api/config/plan": () => ({
          ok: false,
          error: { message: 'There is no profile named "x"', path: "automations.a.profile" },
          changes: [],
          warnings: [],
        }),
      }).fetch,
    );
    const g = bad.write("pifi.yaml", "version: 1\n");
    expect(await run(bad.ctx, "plan", g, ...conn)).toBe(1);
    expect(bad.ctx.errors[0]).toBe('There is no profile named "x" (automations.a.profile)');
  });
});
