import type { Host } from "@pifi/protocol";
import { useMemo } from "react";
import { useLocation } from "react-router";
import { create } from "zustand";
import { usePrefs } from "../../prefs";
import { useSyncStore } from "../../sync/store";
import { type ActionId, isActionId } from "./actions";
import { COMPOSER_VIM_BINDINGS, DEFAULT_BINDINGS, type KeymapContext } from "./defaults";
import { chordId, parseChord, parseSequence } from "./keys";
import { type PiPlatform, resolvePiBindings } from "./piKeymap";
import { isMac, piPlatform } from "./platform";

export type KeymapOverrides = Partial<Record<KeymapContext, Partial<Record<string, string[]>>>>;

export interface Shadowed {
  context: KeymapContext;
  action: ActionId;
  key: string;
  by: ActionId;
  source: "pifi" | "pi" | "override";
}

export type NormalEntry = ActionId | { prefix: "marks.set" | "marks.jump" };

export interface Keymap {
  /** chordId to action. */
  global: Map<string, ActionId>;
  composer: Map<string, ActionId>;
  /** The joined token sequence (`g g`) to its action, or a marks prefix. */
  normal: Map<string, NormalEntry>;
  /** Every proper prefix of a normal sequence. */
  normalPrefixes: Set<string>;
  /** One character to action. */
  leader: Map<string, ActionId>;
  /** Chords an extension may not bind. */
  reservedChords: Set<string>;
  shadowed: Shadowed[];
  /** Where the prompt box's Pi keys came from. */
  piSource: { hostName: string | null; fromHost: boolean };
  /** The chord id of every key bound to an action in the global and composer contexts, by action. */
  chordsOf: Map<ActionId, string[]>;
}

const MARKS: ReadonlySet<string> = new Set(["marks.set", "marks.jump"]);
const LIST_KEYS = ["ctrl+n", "ctrl+p", "ctrl+j", "ctrl+k"];

interface Entry {
  action: ActionId;
  keys: string[];
  source: "pifi" | "pi" | "override";
}

function entriesFor(context: KeymapContext, base: Entry[], overrides: KeymapOverrides): Entry[] {
  const over = overrides[context] ?? {};
  const out = base.map((e) => {
    const o = over[e.action];
    return o ? { action: e.action, keys: o, source: "override" as const } : e;
  });
  const seen = new Set(out.map((e) => e.action));
  for (const [id, keys] of Object.entries(over)) {
    if (keys && isActionId(id) && !seen.has(id)) out.push({ action: id, keys, source: "override" });
  }
  return out;
}

const fromDefaults = (bindings: Partial<Record<ActionId, string[]>>): Entry[] =>
  (Object.entries(bindings) as [ActionId, string[]][]).map(([action, keys]) => ({
    action,
    keys,
    source: "pifi" as const,
  }));

export function buildKeymap(opts: {
  mac: boolean;
  platform: PiPlatform;
  vim: boolean;
  overrides: KeymapOverrides;
  piHost: Pick<Host, "name" | "piKeybindings"> | null;
}): Keymap {
  const { mac, vim, overrides } = opts;
  const shadowed: Shadowed[] = [];
  const chordsOf = new Map<ActionId, string[]>();
  const note = (action: ActionId, id: string) => {
    const list = chordsOf.get(action) ?? [];
    list.push(id);
    chordsOf.set(action, list);
  };

  const chordMap = (
    context: "global" | "composer",
    entries: Entry[],
    taken?: Map<string, ActionId>,
  ): Map<string, ActionId> => {
    const map = new Map<string, ActionId>();
    for (const e of entries) {
      for (const spec of e.keys) {
        const chord = parseChord(spec, mac);
        if (!chord) continue;
        const id = chordId(chord);
        const blocker = taken?.get(id) ?? map.get(id);
        if (blocker && blocker !== e.action) {
          shadowed.push({ context, action: e.action, key: spec, by: blocker, source: e.source });
          continue;
        }
        map.set(id, e.action);
        note(e.action, id);
      }
    }
    return map;
  };

  const global = chordMap(
    "global",
    entriesFor("global", fromDefaults(DEFAULT_BINDINGS.global), overrides),
  );

  const pi = resolvePiBindings(opts.piHost, opts.platform);
  const composerBase: Entry[] = [
    ...pi.map((p) => ({ action: p.action, keys: p.keys, source: "pi" as const })),
    ...fromDefaults(DEFAULT_BINDINGS.composer),
    ...(vim ? fromDefaults(COMPOSER_VIM_BINDINGS) : []),
  ];
  const composer = chordMap("composer", entriesFor("composer", composerBase, overrides), global);

  const normal = new Map<string, NormalEntry>();
  const normalPrefixes = new Set<string>();
  if (vim) {
    for (const e of entriesFor("normal", fromDefaults(DEFAULT_BINDINGS.normal), overrides)) {
      for (const spec of e.keys) {
        const tokens = parseSequence(spec, mac);
        if (!tokens) continue;
        const seq = tokens.join(" ");
        const existing = normal.get(seq);
        if (existing) {
          shadowed.push({
            context: "normal",
            action: e.action,
            key: spec,
            by: typeof existing === "string" ? existing : existing.prefix,
            source: e.source,
          });
          continue;
        }
        normal.set(seq, MARKS.has(e.action) ? { prefix: e.action as "marks.set" } : e.action);
        if (!MARKS.has(e.action))
          for (let i = 1; i < tokens.length; i++) normalPrefixes.add(tokens.slice(0, i).join(" "));
      }
    }
  }

  const leader = new Map<string, ActionId>();
  if (vim) {
    for (const e of entriesFor("leader", fromDefaults(DEFAULT_BINDINGS.leader), overrides)) {
      for (const key of e.keys) {
        if ([...key].length !== 1) continue;
        const existing = leader.get(key);
        if (existing && existing !== e.action) {
          shadowed.push({
            context: "leader",
            action: e.action,
            key,
            by: existing,
            source: e.source,
          });
          continue;
        }
        leader.set(key, e.action);
      }
    }
  }

  const reservedChords = new Set<string>([...global.keys(), ...composer.keys(), ...LIST_KEYS]);
  return {
    global,
    composer,
    normal,
    normalPrefixes,
    leader,
    reservedChords,
    shadowed,
    piSource: {
      hostName: opts.piHost?.name ?? null,
      fromHost: opts.piHost?.piKeybindings != null,
    },
    chordsOf,
  };
}

const CONTEXTS: readonly KeymapContext[] = ["global", "normal", "composer", "leader"];

/** Check a custom-keys JSON text; the error names the first problem. */
export function validateOverrides(
  json: string,
  mac = isMac(),
): { ok: true; value: KeymapOverrides } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = json.trim() === "" ? {} : JSON.parse(json);
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${(e as Error).message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return { ok: false, error: 'Expected an object like { "global": { … } }' };
  for (const [context, actions] of Object.entries(parsed)) {
    if (!CONTEXTS.includes(context as KeymapContext))
      return {
        ok: false,
        error: `Unknown context "${context}" (use global, normal, composer or leader)`,
      };
    if (actions === null || typeof actions !== "object" || Array.isArray(actions))
      return { ok: false, error: `${context}: expected an object of action ids` };
    for (const [action, keys] of Object.entries(actions)) {
      if (!isActionId(action))
        return { ok: false, error: `${context}: unknown action "${action}"` };
      if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string"))
        return { ok: false, error: `${context} › ${action}: expected a list of keys` };
      for (const key of keys as string[]) {
        const valid =
          context === "leader"
            ? [...key].length === 1
            : context === "normal"
              ? parseSequence(key, mac) !== null
              : parseChord(key, mac) !== null;
        if (!valid) return { ok: false, error: `${context} › ${action}: "${key}" is not a key` };
      }
    }
  }
  return { ok: true, value: parsed as KeymapOverrides };
}

export const keymapStore = create<{ keymap: Keymap | null }>()(() => ({ keymap: null }));

let fallback: Keymap | null = null;
/** The keymap the runtime last published, or the stock one before it has. */
export function currentKeymap(): Keymap {
  const published = keymapStore.getState().keymap;
  if (published) return published;
  fallback ??= buildKeymap({
    mac: isMac(),
    platform: piPlatform(),
    vim: true,
    overrides: {},
    piHost: null,
  });
  return fallback;
}

/** The session in the route, or the last one opened, and its host. */
function useKeymapHost(): Pick<Host, "name" | "piKeybindings"> | null {
  const { pathname } = useLocation();
  const routeId = /^\/code\/([^/]+)/.exec(pathname)?.[1];
  const lastId = usePrefs((s) => s.lastSessionId);
  const id = routeId ? decodeURIComponent(routeId) : lastId;
  return useSyncStore((s) => {
    const hostId = id ? s.sessions[id]?.hostId : undefined;
    return hostId ? (s.hosts[hostId] ?? null) : null;
  });
}

export function useKeymap(): Keymap {
  const vim = usePrefs((s) => s.vimNavigation);
  const overrides = usePrefs((s) => s.keymapOverrides);
  const host = useKeymapHost();
  const piKeybindings = host?.piKeybindings;
  const name = host?.name;
  return useMemo(
    () =>
      buildKeymap({
        mac: isMac(),
        platform: piPlatform(),
        vim,
        overrides,
        piHost: host ? { name: name ?? "", piKeybindings } : null,
      }),
    [vim, overrides, host, name, piKeybindings],
  );
}
