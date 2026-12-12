import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type ConfigServer, PifiConfigFile, SERVER_ENV, SETTINGS_ENV } from "@pifi/protocol";
import { type Document, LineCounter, parseDocument } from "yaml";

/**
 * Reading `pifi.yaml` (docs/configuration.md): a file, or a folder of `*.yaml`/`*.yml` files read
 * in name order; `${VAR}` filled in from the environment; the files merged and checked against
 * the schema. Errors say which file and line.
 */

type Env = Record<string, string | undefined>;

export interface ConfigError {
  message: string;
  file?: string;
  line?: number;
  path?: string;
}

export interface ConfigSource {
  doc: PifiConfigFile;
  /** Absolute paths, in the order they were read. */
  files: string[];
  /** Over the names and contents of the files: changes when any of them does. */
  hash: string;
}

export type LoadResult = { ok: true; source: ConfigSource } | { ok: false; error: ConfigError };

const INTERPOLATION = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Fill `${VAR}` and `${VAR:-default}` in a string from the environment; `$$` is a literal `$`.
 * A variable that is not set (or is empty) and has no default is an error.
 */
export function interpolate(
  text: string,
  env: Env,
): { ok: true; value: string } | { ok: false; missing: string } {
  let missing: string | null = null;
  const value = text.replace(INTERPOLATION, (match, name?: string, fallback?: string) => {
    if (match === "$$") return "$";
    const v = env[name!];
    if (v !== undefined && v !== "") return v;
    if (fallback !== undefined) return fallback;
    missing ??= name!;
    return match;
  });
  return missing === null ? { ok: true, value } : { ok: false, missing };
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Interpolate every string value (not the keys) of a parsed document; the path of a failure. */
function interpolateTree(
  value: unknown,
  env: Env,
  path: (string | number)[],
): { value: unknown } | { error: { missing: string; path: (string | number)[] } } {
  if (typeof value === "string") {
    const r = interpolate(value, env);
    return r.ok ? { value: r.value } : { error: { missing: r.missing, path } };
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const [i, item] of value.entries()) {
      const r = interpolateTree(item, env, [...path, i]);
      if ("error" in r) return r;
      out.push(r.value);
    }
    return { value: out };
  }
  if (isPlain(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, item] of Object.entries(value)) {
      const r = interpolateTree(item, env, [...path, k]);
      if ("error" in r) return r;
      out[k] = r.value;
    }
    return { value: out };
  }
  return { value };
}

interface Parsed {
  file: string;
  text: string;
  doc: Document.Parsed;
  lines: LineCounter;
  value: Record<string, unknown>;
}

/** Where a path is in a file: the node at the path, else the nearest parent. */
function lineOf(p: Parsed, path: readonly (string | number)[]): number | undefined {
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? p.doc.contents : p.doc.getIn(path.slice(0, n), true);
    const range = (node as { range?: [number, number, number] } | null | undefined)?.range;
    if (range) return p.lines.linePos(range[0]).line;
  }
  return undefined;
}

const dotted = (path: readonly (string | number)[]) => path.join(".");

/** The files a path stands for: one file, or the `*.yaml` and `*.yml` files of a folder. */
function filesOf(path: string): { files: string[] } | { error: ConfigError } {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch {
    return { error: { message: `${path} does not exist`, file: path } };
  }
  if (!stat.isDirectory()) return { files: [path] };
  let entries: string[];
  try {
    entries = readdirSync(path);
  } catch (err) {
    return { error: { message: `Cannot read ${path}: ${String(err)}`, file: path } };
  }
  // Editors leave hidden lock and backup files (`.#pifi.yaml`, a dangling link): never read them.
  const isFile = (n: string) => {
    try {
      return statSync(join(path, n)).isFile();
    } catch {
      return false;
    }
  };
  const names = entries
    .filter((n) => !n.startsWith(".") && /\.ya?ml$/i.test(n) && isFile(n))
    .sort();
  if (names.length === 0) {
    return { error: { message: `${path} has no .yaml or .yml files`, file: path } };
  }
  return { files: names.map((n) => join(path, n)) };
}

/** The maps whose children are named things: the same name in two files is an error. */
const NAMED_LEVELS = new Set([
  "hosts",
  "profiles",
  "projects",
  "scopes",
  "automations",
  "policies.rules",
  "policies.builtIns",
]);

/** The files merged: maps merge, a named thing or a leaf may be given in one file only. */
function merge(files: Parsed[]): { value: Record<string, unknown> } | { error: ConfigError } {
  const out: Record<string, unknown> = {};
  const owner = new Map<string, Parsed>();
  let failure: ConfigError | undefined;
  const dup = (p: Parsed, path: (string | number)[]) => {
    const line = lineOf(p, path);
    const first = owner.get(dotted(path));
    failure ??= {
      message: `${dotted(path)} is declared in ${first ? basename(first.file) : "another file"} and in ${basename(p.file)}`,
      file: p.file,
      ...(line === undefined ? {} : { line }),
      path: dotted(path),
    };
  };
  const into = (
    target: Record<string, unknown>,
    from: Record<string, unknown>,
    path: string[],
    p: Parsed,
  ) => {
    for (const [k, v] of Object.entries(from)) {
      if (failure) return;
      const at = [...path, k];
      const id = dotted(at);
      if (path.length === 0 && k === "version") {
        if (target.version !== undefined && target.version !== v) dup(p, at);
        target.version = v;
        owner.set(id, p);
      } else if (NAMED_LEVELS.has(dotted(path))) {
        if (k in target) dup(p, at);
        else {
          target[k] = v;
          owner.set(id, p);
        }
      } else if (isPlain(v) && (!(k in target) || isPlain(target[k]))) {
        if (!isPlain(target[k])) target[k] = {};
        into(target[k] as Record<string, unknown>, v, at, p);
      } else if (k in target) dup(p, at);
      else {
        target[k] = v;
        owner.set(id, p);
      }
    }
  };
  for (const p of files) into(out, p.value, [], p);
  return failure ? { error: failure } : { value: out };
}

/** Read, fill in, merge and check the configuration at `path` (a file or a folder). */
export function loadConfigSource(path: string, env: Env): LoadResult {
  const found = filesOf(path);
  if ("error" in found) return { ok: false, error: found.error };
  const texts: Array<{ file: string; text: string }> = [];
  for (const file of found.files) {
    try {
      texts.push({ file, text: readFileSync(file, "utf8") });
    } catch (err) {
      return { ok: false, error: { message: `Cannot read ${file}: ${String(err)}`, file } };
    }
  }
  return loadConfigTexts(texts, env);
}

/** A configuration given as text (one file), for checking what a change would do. */
export function loadConfigText(text: string, env: Env, file = "pifi.yaml"): LoadResult {
  return loadConfigTexts([{ file, text }], env);
}

export function loadConfigTexts(
  inputs: Array<{ file: string; text: string }>,
  env: Env,
): LoadResult {
  const hash = createHash("sha256");
  const parsed: Parsed[] = [];
  for (const { file, text } of inputs) {
    hash.update(`${basename(file)}\0${text}\0`);
    const lines = new LineCounter();
    const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: true });
    const first = doc.errors[0];
    if (first) {
      return {
        ok: false,
        error: {
          message: first.message.split("\n")[0]!,
          file,
          line: lines.linePos(first.pos[0]).line,
        },
      };
    }
    const raw = doc.toJS({ maxAliasCount: 100 }) as unknown;
    if (raw !== null && !isPlain(raw)) {
      return {
        ok: false,
        error: { message: "A configuration file is a map of settings", file, line: 1 },
      };
    }
    const p: Parsed = { file, text, doc, lines, value: {} };
    const filled = interpolateTree(raw ?? {}, env, []);
    if ("error" in filled) {
      const at = filled.error.path;
      const line = lineOf({ ...p, value: {} }, at);
      return {
        ok: false,
        error: {
          message: `\${${filled.error.missing}} is not set (use \${${filled.error.missing}:-default} for a default)`,
          file,
          ...(line === undefined ? {} : { line }),
          ...(at.length > 0 ? { path: dotted(at) } : {}),
        },
      };
    }
    p.value = filled.value as Record<string, unknown>;
    parsed.push(p);
  }
  const merged = merge(parsed);
  if ("error" in merged) return { ok: false, error: merged.error };
  if (merged.value.version === undefined) {
    return {
      ok: false,
      error: { message: "Add `version: 1` to the configuration", file: parsed[0]!.file, line: 1 },
    };
  }
  const checked = PifiConfigFile.safeParse(merged.value);
  if (!checked.success) {
    const issue = checked.error.issues[0]!;
    const at = issue.path.map((k) => (typeof k === "symbol" ? String(k) : k));
    // An unknown key is reported on its parent: point at the key itself.
    if (issue.code === "unrecognized_keys" && issue.keys[0] !== undefined) at.push(issue.keys[0]);
    // Which file holds it: the first that has the node, else the first file.
    const home = parsed.find((p) => at.length > 0 && p.doc.hasIn(at)) ?? parsed[0]!;
    const line = lineOf(home, at);
    return {
      ok: false,
      error: {
        message: issue.message,
        file: home.file,
        ...(line === undefined ? {} : { line }),
        ...(at.length > 0 ? { path: dotted(at) } : {}),
      },
    };
  }
  return {
    ok: true,
    source: { doc: checked.data, files: inputs.map((i) => i.file), hash: hash.digest("hex") },
  };
}

// ---- environment ----------------------------------------------------------------------------

/** The value of a (dotted) server key in the document, as the string its variable would hold. */
function serverValue(server: ConfigServer | undefined, key: string): string | undefined {
  let v: unknown = server;
  for (const part of key.split(".")) v = isPlain(v) ? v[part] : undefined;
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.join(",");
  return String(v);
}

/** A fingerprint of the `server:` section: when it changes, a restart is needed to apply it. */
export function serverHash(doc: PifiConfigFile | null): string {
  return createHash("sha256")
    .update(JSON.stringify(doc?.server ?? null))
    .digest("hex");
}

export interface ServerEnvResult {
  /** The variables the file stands for (those the environment does not set), and secrets read from files. */
  overlay: Record<string, string>;
  error?: ConfigError;
}

/**
 * The environment the coordinator starts from: the file's `server:` values for the variables the
 * environment leaves alone, and every secret's `<NAME>_FILE` read. A secret may come from one
 * place only (the environment, a file the environment names, or the configuration file), as in
 * Authelia, so a leftover value cannot silently outrank the one meant.
 */
export function serverEnv(doc: PifiConfigFile | null, env: Env): ServerEnvResult {
  const overlay: Record<string, string> = {};
  const set = (name: string) => (env[name]?.trim() ? env[name]!.trim() : undefined);
  for (const [key, spec] of Object.entries(SERVER_ENV)) {
    const fromFile = serverValue(doc?.server, key);
    const fromEnv = set(spec.env);
    const fromSecretFile = spec.secret ? set(`${spec.env}_FILE`) : undefined;
    const places = [
      fromEnv && `${spec.env} in the environment`,
      fromSecretFile && `${spec.env}_FILE`,
      fromFile !== undefined && `server.${key} in the configuration file`,
    ].filter((x): x is string => !!x);
    if (spec.secret && places.length > 1) {
      return {
        overlay,
        error: { message: `${spec.env} is set in more than one place: ${places.join(" and ")}` },
      };
    }
    if (fromSecretFile) {
      try {
        overlay[spec.env] = readFileSync(fromSecretFile, "utf8").replace(/\r?\n$/, "");
      } catch (err) {
        return {
          overlay,
          error: { message: `${spec.env}_FILE ${fromSecretFile} cannot be read: ${String(err)}` },
        };
      }
      continue;
    }
    if (fromEnv === undefined && fromFile !== undefined) overlay[spec.env] = fromFile;
  }
  return { overlay };
}

/** Secrets named by `<NAME>_FILE`, for a coordinator started without a configuration file. */
export function secretFilesEnv(env: Env): ServerEnvResult {
  return serverEnv(null, env);
}

export interface SettingsEnv {
  /** The settings the environment sets, as `{ section: { key: value } }`. */
  values: Record<string, Record<string, unknown>>;
  /** Which variable set each setting: `automations.maxConcurrent` to `PIFI_AUTOMATIONS_MAX_CONCURRENT`. */
  byPath: Record<string, string>;
  error?: ConfigError;
}

/** Settings from `SETTINGS_ENV` variables: a bad value is an error naming the variable. */
export function settingsFromEnv(env: Env): SettingsEnv {
  const out: SettingsEnv = { values: {}, byPath: {} };
  for (const [name, spec] of Object.entries(SETTINGS_ENV)) {
    const raw = env[name]?.trim();
    if (raw === undefined || raw === "") continue;
    let value: unknown;
    switch (spec.kind) {
      case "int":
        if (!/^-?\d+$/.test(raw)) {
          return { ...out, error: { message: `${name} must be a whole number, got "${raw}"` } };
        }
        value = Number(raw);
        break;
      case "bool":
        if (!/^(true|false|1|0)$/i.test(raw)) {
          return { ...out, error: { message: `${name} must be true or false, got "${raw}"` } };
        }
        value = /^(true|1)$/i.test(raw);
        break;
      case "time-or-off":
        if (raw.toLowerCase() === "off") value = null;
        else if (/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(raw)) value = raw;
        else return { ...out, error: { message: `${name} must be HH:MM or off, got "${raw}"` } };
        break;
      case "name-or-none":
        value = raw.toLowerCase() === "none" ? null : raw;
        break;
      default:
        value = raw;
    }
    const [section, ...rest] = spec.path;
    out.values[section] ??= {};
    let at: Record<string, unknown> = out.values[section]!;
    for (const part of rest.slice(0, -1)) {
      if (!isPlain(at[part])) at[part] = {};
      at = at[part] as Record<string, unknown>;
    }
    at[rest[rest.length - 1]!] = value;
    out.byPath[spec.path.join(".")] = name;
  }
  return out;
}
