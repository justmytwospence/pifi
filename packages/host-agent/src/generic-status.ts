import { stripVTControlCharacters } from "node:util";

export interface GenericStatus {
  title: string;
  step: string;
}

/** A trailing terminal key hint: "(ctrl+y to cycle)", "(shift+tab to cycle)", "(tab to accept)". */
export const KEY_HINT =
  /\s*\((?:(?:ctrl|alt|shift|cmd|meta|option|super)\+\S+?|tab|enter|esc|f\d{1,2})\s+to\s+[^)]*\)\s*$/i;
/** Leading decorative symbols ("⏵⏵ ", "✦ "); `So` only, so "−12k" and "~12:03" keep their sign. */
export const LEADING_GLYPHS = /^(?:\p{So}\uFE0F?\s*)+/u;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The key without a `pi-` prefix, split into words; the key itself when nothing is left. */
export function genericStatusWords(key: string): string[] {
  const words = key
    .replace(/^pi[-_]/i, "")
    .split(/[-_\s]+/)
    .filter(Boolean);
  return words.length ? words : [key];
}

/**
 * An unclaimed Pi status as a quiet chip: the key as its title and the text without terminal
 * key hints, leading symbols and the key itself. `fullTitle` uses every word of the key, for
 * two statuses whose first words collide.
 */
export function formatGenericStatus(key: string, raw: string, fullTitle = false): GenericStatus {
  let clean = stripVTControlCharacters(raw).trim();
  const unhinted = clean.replace(KEY_HINT, "").trim();
  if (unhinted) clean = unhinted;
  clean = clean.replace(LEADING_GLYPHS, "").trim();
  const words = genericStatusWords(key);
  const joined = words.join(" ");
  const base = fullTitle ? joined : words[0]!;
  const title = (base ? base[0]!.toUpperCase() + base.slice(1) : key).slice(0, 100);
  const strippedKey = key.replace(/^pi[-_]/i, "");
  const prefixes = [...new Set([joined, key, strippedKey, words[0]!])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const prefix = new RegExp(
    `^(?:${prefixes.map(escapeRegExp).join("|")})(?:\\s*[:·-]\\s*|\\s+)`,
    "i",
  );
  const step = clean.replace(prefix, "").trim();
  return { title, step: step || clean };
}
