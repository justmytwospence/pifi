import { useEffect, useMemo, useReducer } from "react";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { useSchemeTheme } from "../app/theme";
import type { ShikiThemeId } from "../app/themeRegistry";

/** Languages are loaded on first use, one chunk each. */
const LANG_LOADERS: Record<string, () => Promise<unknown>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
};

/** Syntax themes load on first use, one chunk each. */
export const SHIKI_THEME_LOADERS: Record<ShikiThemeId, () => Promise<unknown>> = {
  "github-light": () => import("shiki/themes/github-light.mjs"),
  "github-dark": () => import("shiki/themes/github-dark.mjs"),
  "solarized-light": () => import("shiki/themes/solarized-light.mjs"),
  "solarized-dark": () => import("shiki/themes/solarized-dark.mjs"),
  "github-light-default": () => import("shiki/themes/github-light-default.mjs"),
  "github-dark-default": () => import("shiki/themes/github-dark-default.mjs"),
  "catppuccin-latte": () => import("shiki/themes/catppuccin-latte.mjs"),
  "catppuccin-mocha": () => import("shiki/themes/catppuccin-mocha.mjs"),
  "gruvbox-light-medium": () => import("shiki/themes/gruvbox-light-medium.mjs"),
  "gruvbox-dark-medium": () => import("shiki/themes/gruvbox-dark-medium.mjs"),
  "rose-pine-dawn": () => import("shiki/themes/rose-pine-dawn.mjs"),
  nord: () => import("shiki/themes/nord.mjs"),
  dracula: () => import("shiki/themes/dracula.mjs"),
  "tokyo-night": () => import("shiki/themes/tokyo-night.mjs"),
  "one-dark-pro": () => import("shiki/themes/one-dark-pro.mjs"),
};

const ALIASES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  json5: "jsonc",
  css: "css",
  scss: "scss",
  html: "html",
  htm: "html",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  console: "shellscript",
  shellscript: "shellscript",
  py: "python",
  python: "python",
  go: "go",
  rs: "rust",
  rust: "rust",
  sql: "sql",
  dockerfile: "dockerfile",
  diff: "diff",
  patch: "diff",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  swift: "swift",
  rb: "ruby",
  ruby: "ruby",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  lua: "lua",
};

/** A supported language for a file name, extension or fence alias; null when there is none. */
export function langFor(nameOrLang: string | undefined): string | null {
  if (!nameOrLang) return null;
  const base = (nameOrLang.split("/").pop() ?? "").toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : base;
  return ALIASES[ext] ?? null;
}

const LANGUAGE_NAMES: Record<string, string> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  jsonc: "JSON with comments",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  yaml: "YAML",
  toml: "TOML",
  shellscript: "Shell",
  python: "Python",
  go: "Go",
  rust: "Rust",
  sql: "SQL",
  dockerfile: "Dockerfile",
  diff: "Diff",
  xml: "XML",
  swift: "Swift",
  ruby: "Ruby",
  java: "Java",
  c: "C",
  cpp: "C++",
  lua: "Lua",
};

/** A language's display name ("TypeScript"); null when there is none. */
export function languageName(lang: string | null): string | null {
  return lang ? (LANGUAGE_NAMES[lang] ?? null) : null;
}

const MAX_CHARS = 200_000;
const MAX_LINES = 5000;

export function shouldHighlight(text: string, lang: string | null): boolean {
  if (!lang || !(lang in LANG_LOADERS)) return false;
  if (text.length > MAX_CHARS) return false;
  let lines = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++;
  return lines <= MAX_LINES;
}

export type Token = { content: string; style?: Record<string, string> };

let highlighter: Promise<HighlighterCore> | undefined;
const loaded = new Map<string, Promise<void>>();
const loadedThemes = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return highlighter;
}

/** Consecutive lines in one language; `prefix` is what stands before each line's source. */
export interface Segment {
  lang: string | null;
  lines: string[];
  prefix?: string[];
}

/** How a block is read: source in its language, a shell command, or what a tool printed. */
export type CodeKind = "source" | "command" | "output";

const HEREDOC = /(?<!<)<<(-?)[ \t]*(["']?)([A-Za-z_]\w*)\2/g;
const INTERPRETER = /(?:^|[\s;&|(])(?:[^\s;&|(]*\/)?(python(?:3(?:\.\d+)?)?|node)(?=\s)[^;&|]*$/;

/** A shell command with the Python and JavaScript it feeds to an interpreter as heredocs. */
export function commandSegments(text: string): Segment[] {
  const lines = text.split("\n");
  const out: Segment[] = [];
  const add = (lang: string, line: string) => {
    const last = out[out.length - 1];
    if (last?.lang === lang) last.lines.push(line);
    else out.push({ lang, lines: [line] });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    add("shellscript", line);
    for (const m of line.matchAll(HEREDOC)) {
      const ends = (l: string) => (m[1] ? l.replace(/^\t+/, "") : l) === m[3];
      let end = i + 1;
      while (end < lines.length && !ends(lines[end]!)) end++;
      if (end >= lines.length) break; // Still being written, or not a heredoc: all of it is shell.
      const by = INTERPRETER.exec(line.slice(0, m.index))?.[1];
      const lang = by ? (by === "node" ? "javascript" : "python") : "shellscript";
      for (let j = i + 1; j < end; j++) add(lang, lines[j]!);
      add("shellscript", lines[end]!);
      i = end;
    }
  }
  return out;
}

/** `path.ext:12:source` (ripgrep, grep -n), with an optional column. */
const MATCH = /^((?:[\w.@~+-]*\/)*[\w.@+-]+\.\w+:(\d+):(?:\d+:)?)(.*)$/;
const DIAGNOSTIC = /^\s*(?:fatal |internal )?(?:error|warning|note|info)\b/i;

/** What a tool printed: a whole JSON document, or search results in each file's language. */
export function outputSegments(text: string): Segment[] | null {
  const trimmed = text.trim();
  if (/^[{[]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return [{ lang: "json", lines: text.split("\n") }];
    } catch {
      // Not a whole document.
    }
  }
  const lines = text.split("\n");
  const out: Segment[] = [];
  let matched = 0;
  let filled = 0;
  let at = Number.NaN;
  let file = "";
  for (const line of lines) {
    if (line.trim() && line !== "--") filled++;
    const m = MATCH.exec(line);
    const path = m ? m[1]!.slice(0, m[1]!.indexOf(":")) : "";
    const lang = m && !DIAGNOSTIC.test(m[3]!) ? langFor(path) : null;
    const last = out[out.length - 1];
    if (!m || !lang) {
      if (last?.lang === null) last.lines.push(line);
      else out.push({ lang: null, lines: [line] });
      continue;
    }
    matched++;
    const n = Number(m[2]);
    // Only neighbouring lines share their syntax: a comment opened in one match ends with it.
    if (last?.lang === lang && file === path && n === at + 1) {
      last.lines.push(m[3]!);
      last.prefix!.push(m[1]!);
    } else out.push({ lang, lines: [m[3]!], prefix: [m[1]!] });
    file = path;
    at = n;
  }
  // A log that mentions a file here and there is still a log.
  return matched > 0 && matched * 2 >= filled ? out : null;
}

function segmentsOf(text: string, lang: string | null, kind: CodeKind): Segment[] | null {
  // The size gate comes first: nothing large is even looked at.
  if (!shouldHighlight(text, "json")) return null;
  if (kind === "command") return commandSegments(text);
  if (lang) return shouldHighlight(text, lang) ? [{ lang, lines: text.split("\n") }] : null;
  return kind === "output" ? outputSegments(text) : null;
}

const cache = new Map<string, Token[][]>();
const readyLangs = new Set<string>();
const readyThemes = new Set<string>();
let ready: HighlighterCore | null = null;

async function load(langs: string[], themes: ShikiThemeId[]): Promise<void> {
  const hl = await getHighlighter();
  ready = hl;
  await Promise.all([
    ...langs.map((lang) => {
      let p = loaded.get(lang);
      if (!p) {
        p = LANG_LOADERS[lang]!()
          .then((m) => hl.loadLanguage(m as never))
          .then(() => void readyLangs.add(lang));
        loaded.set(lang, p);
      }
      return p;
    }),
    ...themes.map((id) => {
      let p = loadedThemes.get(id);
      if (!p) {
        p = hl.loadTheme(SHIKI_THEME_LOADERS[id] as never).then(() => void readyThemes.add(id));
        loadedThemes.set(id, p);
      }
      return p;
    }),
  ]);
}

/** The tokens now, or null while a grammar or theme is still loading. */
function tokenize(
  text: string,
  lang: string,
  light: ShikiThemeId,
  dark: ShikiThemeId,
): Token[][] | null {
  if (!ready || !readyLangs.has(lang) || !readyThemes.has(light) || !readyThemes.has(dark))
    return null;
  const key = `${lang}\0${light}\0${dark}\0${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { tokens } = ready.codeToTokens(text, {
    lang,
    themes: { light, dark },
    defaultColor: false,
  });
  const out = tokens.map((line) =>
    line.map((t) => ({
      content: t.content,
      style: t.htmlStyle as Record<string, string> | undefined,
    })),
  );
  cache.set(key, out);
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return out;
}

function tokenizeSegments(
  segments: Segment[],
  light: ShikiThemeId,
  dark: ShikiThemeId,
): Token[][] | null {
  const out: Token[][] = [];
  for (const s of segments) {
    const lines = s.lang
      ? tokenize(s.lines.join("\n"), s.lang, light, dark)
      : s.lines.map((content) => [{ content }]);
    if (!lines) return null;
    // Shiki drops nothing, but every line of the text keeps its place whatever it returns.
    s.lines.forEach((source, i) => {
      const line: Token[] = lines[i] ?? [{ content: source }];
      const prefix = s.prefix?.[i];
      out.push(prefix ? [{ content: prefix }, ...line] : line);
    });
  }
  return out;
}

/** For tests and anything outside React: load what `text` needs, then its tokens. */
export async function highlight(
  text: string,
  lang: string | null,
  kind: CodeKind = "source",
  light: ShikiThemeId = "github-light",
  dark: ShikiThemeId = "github-dark",
): Promise<Token[][] | null> {
  const segments = segmentsOf(text, lang, kind);
  if (!segments) return null;
  await load(langsOf(segments), [light, dark]);
  return tokenizeSegments(segments, light, dark);
}

const langsOf = (segments: Segment[]) =>
  [...new Set(segments.map((s) => s.lang))].filter((l): l is string => l !== null);

/**
 * Highlighted tokens per line, or null while loading, when unsupported or too large. Always the
 * tokens of this `text`: a changing block never shows what it said before.
 */
export function useHighlight(
  text: string,
  lang: string | null,
  kind: CodeKind = "source",
): Token[][] | null {
  const light = useSchemeTheme("light").shiki;
  const dark = useSchemeTheme("dark").shiki;
  const [arrived, bump] = useReducer((n: number) => n + 1, 0);
  const segments = useMemo(() => segmentsOf(text, lang, kind), [text, lang, kind]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: again once a grammar has arrived
  const tokens = useMemo(
    () => (segments ? tokenizeSegments(segments, light, dark) : null),
    [segments, light, dark, arrived],
  );
  const missing = segments && !tokens ? langsOf(segments).join(",") : null;
  useEffect(() => {
    if (missing === null) return;
    let live = true;
    load(missing.split(",").filter(Boolean), [light, dark]).then(
      () => live && bump(),
      () => {}, // Offline before the chunk came: plain text.
    );
    return () => {
      live = false;
    };
  }, [missing, light, dark]);
  return tokens;
}
