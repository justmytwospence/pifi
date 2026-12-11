import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  interpolate,
  loadConfigSource,
  secretFilesEnv,
  serverEnv,
  settingsFromEnv,
} from "../src/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "pifi-config-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
const fail = (r: ReturnType<typeof loadConfigSource>) => {
  if (r.ok) throw new Error("expected an error");
  return r.error;
};

describe("interpolation", () => {
  const env = { A: "x", EMPTY: "" };
  it("fills in set variables, defaults and $$", () => {
    expect(interpolate("a ${A} b", env)).toEqual({ ok: true, value: "a x b" });
    expect(interpolate("${NOPE:-fallback}", env)).toEqual({ ok: true, value: "fallback" });
    expect(interpolate("${EMPTY:-d}", env)).toEqual({ ok: true, value: "d" });
    expect(interpolate("cost: $$5 and $${A}", env)).toEqual({
      ok: true,
      value: "cost: $5 and ${A}",
    });
    expect(interpolate("{{item.title}} and $HOME", env)).toEqual({
      ok: true,
      value: "{{item.title}} and $HOME",
    });
  });
  it("is an error for a variable that is not set and has no default", () => {
    expect(interpolate("${NOPE}", env)).toEqual({ ok: false, missing: "NOPE" });
    expect(interpolate("${EMPTY}", env)).toEqual({ ok: false, missing: "EMPTY" });
  });
});

describe("loading the file", () => {
  it("reads a file, fills in values, and hashes what it read", () => {
    const dir = folder({
      "pifi.yaml": `version: 1\nserver:\n  publicUrl: \${URL}\nsettings:\n  automations: { maxConcurrent: 2 }\n`,
    });
    const a = loadConfigSource(join(dir, "pifi.yaml"), { URL: "https://pifi.example.com" });
    expect(a.ok && a.source.doc.server?.publicUrl).toBe("https://pifi.example.com");
    expect(a.ok && a.source.doc.settings?.automations).toEqual({ maxConcurrent: 2 });
    expect(a.ok && a.source.files).toEqual([join(dir, "pifi.yaml")]);
    const hash = a.ok && a.source.hash;
    writeFileSync(join(dir, "pifi.yaml"), `version: 1\n`);
    const b = loadConfigSource(dir, {});
    expect(b.ok && b.source.hash).not.toBe(hash);
  });

  it("merges the .yaml and .yml files of a folder in name order, and ignores the rest", () => {
    const dir = folder({
      "20-b.yml": `version: 1\nautomations:\n  b: { project: acme/app, template: { title: t } }\n`,
      "10-a.yaml": `version: 1\nautomations:\n  a: { project: acme/app, template: { title: t } }\nprojects:\n  acme/app: { checks: [x] }\n`,
      "30-settings.yaml": `version: 1\nsettings:\n  sessions: { keepUnreadDays: 3 }\n`,
      "notes.txt": "not yaml: [",
    });
    const r = loadConfigSource(dir, {});
    expect(r.ok && r.source.files.map((f) => f.split("/").pop())).toEqual([
      "10-a.yaml",
      "20-b.yml",
      "30-settings.yaml",
    ]);
    expect(r.ok && Object.keys(r.source.doc.automations ?? {})).toEqual(["a", "b"]);
    expect(r.ok && r.source.doc.settings?.sessions).toEqual({ keepUnreadDays: 3 });
  });

  it("refuses a thing declared in two files, naming both", () => {
    const dir = folder({
      "a.yaml": `version: 1\nautomations:\n  x: { project: acme/app, template: { title: t } }\n`,
      "b.yaml": `version: 1\n\nautomations:\n  x: { project: acme/app, template: { title: t } }\n`,
    });
    expect(fail(loadConfigSource(dir, {}))).toEqual({
      message: "automations.x is declared in a.yaml and in b.yaml",
      file: join(dir, "b.yaml"),
      line: 4,
      path: "automations.x",
    });
    const settings = folder({
      "a.yaml": `version: 1\nsettings:\n  sessions: { keepUnreadDays: 3 }\n`,
      "b.yaml": `version: 1\nsettings:\n  sessions: { keepUnreadDays: 5, archiveWhenClosed: true }\n`,
    });
    expect(fail(loadConfigSource(settings, {})).message).toBe(
      "settings.sessions.keepUnreadDays is declared in a.yaml and in b.yaml",
    );
    const versions = folder({ "a.yaml": "version: 1\n", "b.yaml": "version: 2\n" });
    expect(fail(loadConfigSource(versions, {})).path).toBe("version");
  });

  it("says which file and line a mistake is on", () => {
    const dir = folder({
      "pifi.yaml": `# comment\nversion: 1\nprojects:\n  acme/app:\n    maxConcurrentRuns: 99\n`,
    });
    const e = fail(loadConfigSource(join(dir, "pifi.yaml"), {}));
    expect(e).toMatchObject({
      file: join(dir, "pifi.yaml"),
      line: 5,
      path: "projects.acme/app.maxConcurrentRuns",
    });
    const typo = folder({ "pifi.yaml": `version: 1\nprojcts: {}\n` });
    expect(fail(loadConfigSource(typo, {}))).toMatchObject({
      line: 2,
      message: expect.stringContaining("projcts"),
    });
  });

  it("says what is wrong with the yaml itself, and with a file that cannot be used", () => {
    const bad = folder({ "pifi.yaml": `version: 1\nprojects: [\n` });
    expect(fail(loadConfigSource(join(bad, "pifi.yaml"), {}))).toMatchObject({
      file: join(bad, "pifi.yaml"),
    });
    const twice = folder({ "pifi.yaml": `version: 1\nversion: 1\n` });
    expect(fail(loadConfigSource(twice, {})).line).toBe(2);
    expect(fail(loadConfigSource(join(tmpdir(), "pifi-no-such-config"), {})).message).toMatch(
      /does not exist/,
    );
    const empty = folder({ "notes.txt": "x" });
    expect(fail(loadConfigSource(empty, {})).message).toMatch(/no .yaml or .yml files/);
    const noVersion = folder({ "pifi.yaml": "projects: {}\n" });
    expect(fail(loadConfigSource(noVersion, {})).message).toBe(
      "Add `version: 1` to the configuration",
    );
  });

  it("names the variable and the line of a ${VAR} that is not set", () => {
    const dir = folder({
      "pifi.yaml": `version: 1\nserver:\n  oidc:\n    clientSecret: \${SECRET}\n`,
    });
    expect(fail(loadConfigSource(dir, {}))).toMatchObject({
      message: "${SECRET} is not set (use ${SECRET:-default} for a default)",
      line: 4,
      path: "server.oidc.clientSecret",
    });
  });
});

describe("server settings from the environment", () => {
  const doc = (server: Record<string, unknown>) => {
    const dir = folder({ "pifi.yaml": `version: 1\nserver: ${JSON.stringify(server)}\n` });
    const r = loadConfigSource(dir, {});
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return r.source.doc;
  };

  it("maps the file's server values onto the variables, and the environment wins", () => {
    const d = doc({
      publicUrl: "https://pifi.example.com",
      trustedOrigins: ["https://a.example.com", "https://b.example.com"],
      pairingOnly: false,
      oidc: { issuer: "https://id.example.com", clientId: "pifi", ownerEmail: "me@example.com" },
    });
    expect(serverEnv(d, { PIFI_OIDC_CLIENT_ID: "other" })).toEqual({
      overlay: {
        PIFI_PUBLIC_URL: "https://pifi.example.com",
        PIFI_TRUSTED_ORIGINS: "https://a.example.com,https://b.example.com",
        PIFI_PAIRING_ONLY: "false",
        PIFI_OIDC_ISSUER: "https://id.example.com",
        PIFI_OIDC_OWNER_EMAIL: "me@example.com",
      },
    });
  });

  it("reads a secret from its _FILE, and refuses a secret given in two places", () => {
    const dir = folder({ "secret.txt": "s3cret-value-with-enough-length\n" });
    const file = join(dir, "secret.txt");
    expect(secretFilesEnv({ PIFI_HOST_ENROLL_SECRET_FILE: file })).toEqual({
      overlay: { PIFI_HOST_ENROLL_SECRET: "s3cret-value-with-enough-length" },
    });
    expect(
      secretFilesEnv({ PIFI_HOST_ENROLL_SECRET_FILE: file, PIFI_HOST_ENROLL_SECRET: "x" }).error
        ?.message,
    ).toBe(
      "PIFI_HOST_ENROLL_SECRET is set in more than one place: PIFI_HOST_ENROLL_SECRET in the environment and PIFI_HOST_ENROLL_SECRET_FILE",
    );
    const inFile = doc({ hostEnrollSecret: "from-the-file" });
    expect(serverEnv(inFile, { PIFI_HOST_ENROLL_SECRET: "x" }).error?.message).toMatch(
      /more than one place/,
    );
    expect(serverEnv(inFile, { PIFI_HOST_ENROLL_SECRET_FILE: file }).error?.message).toMatch(
      /more than one place/,
    );
    expect(serverEnv(inFile, {}).overlay).toEqual({ PIFI_HOST_ENROLL_SECRET: "from-the-file" });
    expect(
      secretFilesEnv({ PIFI_OIDC_CLIENT_SECRET_FILE: join(dir, "missing") }).error?.message,
    ).toMatch(/PIFI_OIDC_CLIENT_SECRET_FILE .* cannot be read/);
    mkdirSync(join(dir, "d"));
    expect(secretFilesEnv({}).overlay).toEqual({});
  });
});

describe("settings from the environment", () => {
  it("parses each kind and records which variable set which setting", () => {
    expect(
      settingsFromEnv({
        PIFI_AUTOMATIONS_MAX_CONCURRENT: "2",
        PIFI_SESSIONS_ARCHIVE_WHEN_CLOSED: "false",
        PIFI_ASK_PIFI_DIGEST_TIME: "off",
        PIFI_ASK_PIFI_HOST: "NUC",
        PIFI_ASK_PIFI_PROFILE: "none",
        PIFI_ASK_PIFI_WAKE_ON_REVIEW: "1",
        PIFI_ASK_PIFI_TIMEZONE: "America/Denver",
      }),
    ).toEqual({
      values: {
        automations: { maxConcurrent: 2 },
        sessions: { archiveWhenClosed: false },
        askPifi: {
          digestTime: null,
          host: "NUC",
          profile: null,
          wakeOn: { review: true },
          timezone: "America/Denver",
        },
      },
      byPath: {
        "automations.maxConcurrent": "PIFI_AUTOMATIONS_MAX_CONCURRENT",
        "sessions.archiveWhenClosed": "PIFI_SESSIONS_ARCHIVE_WHEN_CLOSED",
        "askPifi.digestTime": "PIFI_ASK_PIFI_DIGEST_TIME",
        "askPifi.host": "PIFI_ASK_PIFI_HOST",
        "askPifi.profile": "PIFI_ASK_PIFI_PROFILE",
        "askPifi.wakeOn.review": "PIFI_ASK_PIFI_WAKE_ON_REVIEW",
        "askPifi.timezone": "PIFI_ASK_PIFI_TIMEZONE",
      },
    });
    expect(settingsFromEnv({}).values).toEqual({});
    expect(settingsFromEnv({ PIFI_AUTOMATIONS_MAX_CONCURRENT: "" }).values).toEqual({});
  });

  it("names the variable of a bad value", () => {
    expect(settingsFromEnv({ PIFI_AUTOMATIONS_MAX_CONCURRENT: "two" }).error?.message).toBe(
      'PIFI_AUTOMATIONS_MAX_CONCURRENT must be a whole number, got "two"',
    );
    expect(settingsFromEnv({ PIFI_ASK_PIFI_ENABLED: "maybe" }).error?.message).toBe(
      'PIFI_ASK_PIFI_ENABLED must be true or false, got "maybe"',
    );
    expect(settingsFromEnv({ PIFI_ASK_PIFI_DIGEST_TIME: "9am" }).error?.message).toBe(
      'PIFI_ASK_PIFI_DIGEST_TIME must be HH:MM or off, got "9am"',
    );
  });
});
