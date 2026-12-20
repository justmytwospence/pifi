// The deploy/ templates people copy: every released image they pin matches the repository's
// version, every Compose recipe is complete, and (where Docker is installed) each one parses with
// its .env.example. A release that bumps package.json but not deploy/ fails here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const deploy = join(root, "deploy");
const recipes = join(deploy, "compose");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const recipeDirs = readdirSync(recipes)
  .map((name) => join(recipes, name))
  .filter((p) => statSync(p).isDirectory());

test("deploy templates pin the current release", () => {
  const pins = [];
  for (const file of walk(deploy)) {
    for (const m of readFileSync(file, "utf8").matchAll(
      /ghcr\.io\/justmytwospence\/pifi:(\d+\.\d+\.\d+)\b/g,
    ))
      pins.push(`${relative(root, file)}: ${m[1]}`);
  }
  assert.ok(pins.length > 0, "no pinned image found under deploy/");
  const stale = pins.filter((p) => !p.endsWith(`: ${version}`));
  assert.deepEqual(stale, [], `pin ghcr.io/justmytwospence/pifi:${version}`);
});

test("the iOS app carries the current release", () => {
  const config = readFileSync(join(root, "ios/Config/Shared.xcconfig"), "utf8");
  assert.match(config, new RegExp(`^MARKETING_VERSION = ${version.replace(/\./g, "\\.")}$`, "m"));
});

test("every recipe has compose.yaml and an .env.example covering its required variables", () => {
  assert.ok(recipeDirs.length > 0);
  for (const dir of recipeDirs) {
    const name = relative(root, dir);
    assert.ok(existsSync(join(dir, "compose.yaml")), `${name}/compose.yaml`);
    assert.ok(existsSync(join(dir, ".env.example")), `${name}/.env.example`);
    const compose = readFileSync(join(dir, "compose.yaml"), "utf8");
    const env = readFileSync(join(dir, ".env.example"), "utf8");
    for (const [, key] of compose.matchAll(/\$\{([A-Z0-9_]+):\?/g))
      assert.match(env, new RegExp(`^${key}=.+`, "m"), `${name}/.env.example sets ${key}`);
  }
});

test("docs/docker-compose.md describes every recipe", () => {
  const guide = readFileSync(join(root, "docs", "docker-compose.md"), "utf8");
  for (const dir of recipeDirs) {
    const link = `../${relative(root, dir)}/`;
    assert.ok(guide.includes(link), `docs/docker-compose.md links ${link}`);
  }
});

const docker = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("every recipe parses with its .env.example", {
  skip: !docker && "docker not installed",
}, () => {
  for (const dir of recipeDirs) {
    try {
      execFileSync("docker", ["compose", "--env-file", ".env.example", "config", "-q"], {
        cwd: dir,
        stdio: "pipe",
      });
    } catch (error) {
      assert.fail(`${relative(root, dir)}: ${error.stderr?.toString() ?? error}`);
    }
  }
});
