import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONFIG_DAYS,
  ConfigHours,
  ConfigStatus,
  configJsonSchema,
  EMPTY_CONFIG_STATUS,
  PifiConfigFile,
  SECRET_ENV,
  SERVER_ENV,
  SETTINGS_ENV,
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));

/** What a person writes for the uplft workdays. */
const DOC = {
  version: 1,
  settings: { automations: { maxConcurrent: 2 }, sessions: { archiveWhenClosed: false } },
  hosts: { "MacBook-Pro": { checkoutRoot: "~/Projects" } },
  profiles: { Default: { projectTrust: "ask" } },
  projects: {
    "vcomedia/uplft": {
      defaultHost: "MacBook-Pro",
      delivery: {
        ceiling: "pr",
        base: "develop",
        branchTemplate: "feature/{number}-{slug}",
        protectedPaths: [".tools/", ".env*"],
        publishHours: {
          timezone: "America/Los_Angeles",
          spans: [
            { days: ["mon"], start: "17:00", end: "24:00" },
            { days: ["tue", "wed", "thu"], start: "00:00", end: "24:00" },
          ],
        },
      },
    },
  },
  automations: {
    "uplft workdays": {
      project: "vcomedia/uplft",
      host: "MacBook-Pro",
      sources: [
        { kind: "issues", statuses: [], assigned: true, since: "now" },
        { kind: "branches" },
      ],
      recipe: { kind: "staged" },
      deliver: "pr",
      gates: { implement: "ask" },
      reactions: { baseMoved: "rebase", checksFailed: "fix" },
      template: { title: "{{item.title}}", objective: "Follow AGENTS.md.", priority: 2 },
      limits: {
        maxConcurrent: 2,
        activeHours: {
          timezone: "America/Los_Angeles",
          spans: [{ days: ["tue", "wed", "thu"], start: "04:00", end: "08:00" }],
        },
      },
    },
  },
};

describe("pifi.yaml schema", () => {
  it("accepts a document and reads day names as day numbers", () => {
    const doc = PifiConfigFile.parse(DOC);
    expect(doc.projects!["vcomedia/uplft"]!.delivery!.publishHours).toEqual({
      timezone: "America/Los_Angeles",
      spans: [
        { days: [1], start: "17:00", end: "24:00" },
        { days: [2, 3, 4], start: "00:00", end: "24:00" },
      ],
    });
    const a = doc.automations!["uplft workdays"]!;
    expect(a.limits.activeHours).toEqual({
      timezone: "America/Los_Angeles",
      spans: [{ days: [2, 3, 4], start: "04:00", end: "08:00" }],
    });
    // Defaults the file leaves out.
    expect(a).toMatchObject({ profile: null, mode: "fresh", overlap: "skip", enabled: true });
    expect(CONFIG_DAYS[0]).toBe("sun");
  });

  it("retains staged coordination in config and its JSON round trip", () => {
    for (const coordinate of [undefined, true, false]) {
      const recipe = coordinate === undefined ? { kind: "staged" } : { kind: "staged", coordinate };
      const doc = {
        ...DOC,
        automations: { "uplft workdays": { ...DOC.automations["uplft workdays"], recipe } },
      };
      const parsed = PifiConfigFile.parse(JSON.parse(JSON.stringify(doc)));
      expect(parsed.automations!["uplft workdays"]!.recipe).toEqual(recipe);
    }
  });

  it("needs a version and knows no other keys", () => {
    expect(PifiConfigFile.safeParse({}).success).toBe(false);
    expect(PifiConfigFile.safeParse({ version: 2 }).success).toBe(false);
    expect(PifiConfigFile.safeParse({ version: 1 }).success).toBe(true);
    expect(PifiConfigFile.safeParse({ version: 1, projcts: {} }).success).toBe(false);
    expect(PifiConfigFile.safeParse({ version: 1, server: { publicURL: "x" } }).success).toBe(
      false,
    );
    expect(
      PifiConfigFile.safeParse({ version: 1, settings: { sessions: { keepUnreadDay: 3 } } })
        .success,
    ).toBe(false);
  });

  it("wants an automation on a project or a target, and not both", () => {
    const one = DOC.automations["uplft workdays"];
    const bad = (a: unknown) =>
      PifiConfigFile.safeParse({ version: 1, automations: { x: a } }).error?.issues[0]?.message;
    const { project: _p, ...rest } = one;
    expect(bad(rest)).toBe("Give either project or target");
    expect(bad({ ...one, target: { scope: "fieldgoal" } })).toBe("Give either project or target");
    expect(bad({ ...rest, target: { scope: "fieldgoal" } })).toBeUndefined();
    expect(bad({ ...rest, target: { projects: ["a/b", "c/d"] } })).toBeUndefined();
  });

  it("checks hours: days, times and a span that starts where it ends", () => {
    const parse = (h: unknown) => ConfigHours.safeParse(h);
    expect(parse({ timezone: "UTC", spans: [{ start: "09:00", end: "17:00" }] }).success).toBe(
      true,
    );
    expect(parse({ timezone: "UTC", spans: [{ start: "09:00", end: "24:00" }] }).success).toBe(
      true,
    );
    expect(parse({ timezone: "UTC", spans: [{ start: "24:00", end: "08:00" }] }).success).toBe(
      false,
    );
    expect(parse({ timezone: "UTC", spans: [{ start: "09:00", end: "09:00" }] }).success).toBe(
      false,
    );
    expect(
      parse({ timezone: "UTC", spans: [{ days: ["monday"], start: "01:00", end: "02:00" }] })
        .success,
    ).toBe(false);
    expect(parse({ timezone: "UTC", spans: [] }).success).toBe(false);
  });

  it("wants a rule of scope profile to name its profile", () => {
    const rule = {
      scope: "profile",
      phases: ["tool_call"],
      priority: 1,
      enabled: true,
      expression: "true",
    };
    const parse = (r: unknown) =>
      PifiConfigFile.safeParse({ version: 1, policies: { rules: { r } } });
    expect(parse(rule).success).toBe(false);
    expect(parse({ ...rule, profile: "Default" }).success).toBe(true);
    expect(parse({ ...rule, scope: "server" }).success).toBe(true);
    expect(parse({ ...rule, scope: "server", profile: "Default" }).success).toBe(false);
  });

  it("names the environment variables of server settings and secrets", () => {
    expect(SERVER_ENV["oidc.clientSecret"]).toMatchObject({
      env: "PIFI_OIDC_CLIENT_SECRET",
      secret: true,
    });
    expect(SECRET_ENV).toEqual(["PIFI_HOST_ENROLL_SECRET", "PIFI_OIDC_CLIENT_SECRET"]);
    // Every server key of the schema has a variable, and the other way round.
    const flat = (o: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? flat(v as Record<string, unknown>, `${prefix}${k}.`)
          : [`${prefix}${k}`],
      );
    const schema = configJsonSchema() as {
      properties: { server: { properties: Record<string, unknown> } };
    };
    const server = schema.properties.server.properties;
    const keys = Object.entries(server).flatMap(([k, v]) => {
      const nested = (v as { properties?: Record<string, unknown> }).properties;
      return nested ? Object.keys(nested).map((n) => `${k}.${n}`) : [k];
    });
    expect(keys.sort()).toEqual(Object.keys(SERVER_ENV).sort());
    expect(flat({ a: { b: 1 }, c: 2 })).toEqual(["a.b", "c"]);
    // A setting variable is a path into settings, never a list of objects.
    for (const { path } of Object.values(SETTINGS_ENV))
      expect(path.length).toBeGreaterThanOrEqual(2);
  });

  it("describes the status of a file that is not in use", () => {
    expect(ConfigStatus.parse(EMPTY_CONFIG_STATUS)).toEqual(EMPTY_CONFIG_STATUS);
  });

  it("has a committed JSON Schema that matches the zod schema", () => {
    const file = readFileSync(
      resolve(here, "../../../docs/schema/pifi-config.schema.json"),
      "utf8",
    );
    // Regenerate with `pnpm schema` (after `tsc -b`) when this fails.
    expect(file).toBe(`${JSON.stringify(configJsonSchema(), null, 2)}\n`);
  });

  it("documents every environment variable it reads", () => {
    const doc = readFileSync(resolve(here, "../../../docs/configuration.md"), "utf8");
    const names = [
      ...Object.values(SERVER_ENV).map((v) => v.env),
      ...Object.keys(SETTINGS_ENV),
      "PIFI_CONFIG",
    ];
    for (const name of names) expect(doc, name).toContain(`\`${name}`);
    for (const name of SECRET_ENV) expect(doc, `${name}_FILE`).toContain("_FILE");
  });
});
