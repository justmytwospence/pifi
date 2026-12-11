import { type ConfigKind, type ConfigStatus, EMPTY_CONFIG_STATUS } from "@pifi/protocol";
import { useResource } from "../../lib/useResource";
import { apiGet } from "../../sync/api";

export const CONFIG_PATH = "/api/config";

/** The configuration status; an older coordinator (404) or a failed request counts as 'off'. */
export function useConfigStatus() {
  const res = useResource<ConfigStatus>(
    CONFIG_PATH,
    (signal) =>
      apiGet<ConfigStatus>(CONFIG_PATH, undefined, signal).catch(() => EMPTY_CONFIG_STATUS),
    { refreshMs: 30000, cache: true },
  );
  return { ...res, status: res.data ?? EMPTY_CONFIG_STATUS };
}

const WHOLE: Partial<Record<ConfigKind, keyof ConfigStatus["managed"]>> = {
  automation: "automations",
  scope: "scopes",
  profile: "profiles",
  rule: "rules",
};

/**
 * Why a thing (or one of its fields) cannot be edited here, or null when it can. For 'settings',
 * `id` is the section. A project or host needs a field.
 */
export function lockedReason(
  status: ConfigStatus,
  kind: ConfigKind,
  id: string,
  field?: string,
): string | null {
  if (status.state === "off") return null;
  const m = status.managed;
  const whole = WHOLE[kind];
  if (whole) {
    return (m[whole] as string[]).includes(id) ? "Set in pifi.yaml" : null;
  }
  if (!field) return null;
  const table = kind === "project" ? m.projects : kind === "host" ? m.hosts : m.settings;
  if (!Object.hasOwn(table, id) || !table[id]?.includes(field)) return null;
  if (kind === "settings") {
    const v = status.env[`${id}.${field}`];
    if (v) return `Set by ${v}`;
  }
  return "Set in pifi.yaml";
}

/** `lockedReason` for the current status. */
export function useLockedReason(kind: ConfigKind, id: string, field?: string): string | null {
  const { status } = useConfigStatus();
  return lockedReason(status, kind, id, field);
}
