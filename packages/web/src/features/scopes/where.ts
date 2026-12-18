import type { Host, Session } from "@pifi/protocol";
import { isLiveRuntime } from "@pifi/protocol";
import { useFilter } from "../../prefs";

/**
 * Where a session is, as a filter: a terminal client (herdr, tmux, zellij, rex) a live session
 * runs or is viewed in now (`hostId`: the host the client runs on, for its label), or a host.
 */
export type Where = { kind: "client"; id: string; hostId?: string } | { kind: "host"; id: string };

/** The selected place (null: anywhere); persisted per browser, for the Sessions navigator. */
export function useSelectedWhere(): [Where | null, (w: Where | null) => void] {
  return useFilter<Where | null>("codeWhere", null);
}

type HostNames = Record<string, Pick<Host, "name"> & Partial<Pick<Host, "revokedAt">>>;

/** `herdr:default@mac-pro` -> `herdr default`; anything else unchanged. */
export function clientName(id: string): string {
  const m = /^([a-z]+):([^@]+)@(.+)$/.exec(id);
  return m ? `${m[1]} ${m[2]}` : id;
}

/**
 * `herdr:default@mac-pro` -> `herdr default on Mac`: the client, on the PiFi name of the
 * host it runs on (`hostName`), or else the machine name in the id.
 */
export function clientLabel(id: string, hostName?: string | null): string {
  const m = /^([a-z]+):([^@]+)@(.+)$/.exec(id);
  if (!m) return hostName ? `${id} on ${hostName}` : id;
  return `${m[1]} ${m[2]} on ${hostName || m[3]}`;
}

export function whereLabel(w: Where, hosts: HostNames): string {
  if (w.kind === "client") return clientLabel(w.id, w.hostId ? hosts[w.hostId]?.name : null);
  return hosts[w.id]?.name ?? "Unknown host";
}

/** Hosts that are not revoked: the only ones the navigator names or filters by. */
export function liveHostIds(hosts: HostNames): string[] {
  return Object.entries(hosts)
    .filter(([, h]) => !h.revokedAt)
    .map(([id]) => id);
}

/** A stored Where, or null when it names a revoked host (it never appears). */
export function effectiveWhere(stored: Where | null | undefined, hosts: HostNames): Where | null {
  if (!stored) return null;
  // Stored before clients had their name.
  const w: Where =
    (stored as { kind: string }).kind === "terminal"
      ? ({ ...stored, kind: "client" } as Where)
      : stored;
  const hostId = w.kind === "host" ? w.id : w.hostId;
  if (hostId && hosts[hostId]?.revokedAt) return null;
  return w;
}

export function sameWhere(a: Where | null | undefined, b: Where | null | undefined): boolean {
  return (
    !!a &&
    !!b &&
    a.kind === b.kind &&
    a.id === b.id &&
    (a.kind !== "client" || (b.kind === "client" && a.hostId === b.hostId))
  );
}

/** The PiFi host whose name is a viewer's machine name, if any. */
function hostForMachine(hosts: HostNames, machine: string | null): string | undefined {
  if (!machine) return undefined;
  const m = machine.toLowerCase();
  return Object.entries(hosts).find(([, h]) => !h.revokedAt && h.name.toLowerCase() === m)?.[0];
}

type WhereSession = Pick<Session, "hostId" | "external"> &
  Partial<Pick<Session, "viewers" | "connectivity">>;

/** The clients viewing a live session now (`clientId` of its viewers), first the ones a person opened. */
function viewerClients(
  s: WhereSession & Pick<Session, "runtime">,
): { clientId: string; machine: string | null }[] {
  if (!isLiveRuntime(s.runtime)) return [];
  if (s.connectivity !== undefined && s.connectivity !== "connected") return [];
  const out = new Map<string, { clientId: string; machine: string | null }>();
  const viewers = [...(s.viewers ?? [])].sort((a, b) => Number(a.auto) - Number(b.auto));
  for (const v of viewers)
    if (v.clientId && !out.has(v.clientId))
      out.set(v.clientId, { clientId: v.clientId, machine: v.machine });
  return [...out.values()];
}

/**
 * Available hosts, and the clients nonarchived live sessions on those hosts run in (a Pi started
 * by hand) or are viewed in.
 */
export function runLocationOptions(
  hosts: HostNames,
  sessions: Record<string, Session>,
): {
  hosts: { where: Where; label: string }[];
  clients: { where: Where; label: string }[];
} {
  const hostOptions = liveHostIds(hosts).map((id) => {
    const where: Where = { kind: "host", id };
    return { where, label: whereLabel(where, hosts) };
  });
  const clients = new Map<string, { where: Where; label: string }>();
  const usable = Object.values(sessions).filter(
    (s) =>
      s.archivedAt === null &&
      isLiveRuntime(s.runtime) &&
      !!hosts[s.hostId] &&
      !hosts[s.hostId]?.revokedAt,
  );
  for (const s of usable) {
    const client = s.external?.client;
    if (!client) continue;
    const where: Where = { kind: "client", id: client, hostId: s.hostId };
    clients.set(JSON.stringify([s.hostId, client]), { where, label: whereLabel(where, hosts) });
  }
  const named = new Set([...clients.values()].map((o) => o.where.id));
  for (const s of usable) {
    for (const v of viewerClients(s)) {
      if (named.has(v.clientId)) continue;
      named.add(v.clientId);
      const hostId = hostForMachine(hosts, v.machine);
      const where: Where = hostId
        ? { kind: "client", id: v.clientId, hostId }
        : { kind: "client", id: v.clientId };
      clients.set(JSON.stringify([hostId ?? null, v.clientId]), {
        where,
        label: whereLabel(where, hosts),
      });
    }
  }
  const compare = (a: { where: Where; label: string }, b: { where: Where; label: string }) =>
    a.label.localeCompare(b.label) ||
    JSON.stringify(a.where).localeCompare(JSON.stringify(b.where));
  return { hosts: hostOptions.sort(compare), clients: [...clients.values()].sort(compare) };
}

/**
 * Is the session there? A client holds the live Pi started by hand in it (on its host) and the
 * live sessions it views now.
 */
export function sessionIsWhere(
  w: Where | null | undefined,
  s: WhereSession & Pick<Session, "runtime">,
): boolean {
  if (!w) return true;
  if (w.kind === "host") return s.hostId === w.id;
  if (!isLiveRuntime(s.runtime)) return false;
  if (s.external?.client === w.id && (!w.hostId || s.hostId === w.hostId)) return true;
  return viewerClients(s).some((v) => v.clientId === w.id);
}

/** What a row says about where its session runs. */
export interface RowWhere {
  kind: "terminal" | "host";
  label: string;
}

/**
 * Current terminal evidence: the client a hand-started Pi runs in, else a client viewing the
 * session (on the PiFi host named like the viewer's machine, when `hosts` has one), else the
 * host when there are several (`multiHost`). Remembered terminal location is not current and
 * belongs in Details.
 */
export function sessionWhereToken(
  s: WhereSession & Pick<Session, "runtime">,
  hostName: string,
  multiHost: boolean,
  hosts: HostNames = {},
): RowWhere | null {
  if (s.external && isLiveRuntime(s.runtime)) {
    const client = s.external.client;
    if (client) return { kind: "terminal", label: clientLabel(client, hostName) };
    return { kind: "terminal", label: multiHost ? `Terminal on ${hostName}` : "Terminal" };
  }
  const viewed = viewerClients(s)[0];
  if (viewed) {
    const hostId = hostForMachine(hosts, viewed.machine);
    return {
      kind: "terminal",
      label: clientLabel(viewed.clientId, hostId ? hosts[hostId]?.name : null),
    };
  }
  return multiHost ? { kind: "host", label: hostName } : null;
}

/**
 * Details' "Viewed in" line: where the session's terminal is open now. A client's pane is named
 * like `clientLabel` (on the PiFi name of a host with the viewer's machine name, when there is
 * one); any other terminal is `A terminal on <machine>`. Duplicates are removed.
 */
export function shownIn(
  s: Pick<Session, "viewers"> & Partial<Pick<Session, "connectivity">>,
  hosts: HostNames,
): string[] {
  if (s.connectivity !== "connected") return [];
  const out = new Set<string>();
  for (const v of s.viewers ?? []) {
    if (!v.machine) continue;
    if (v.clientId) {
      const machine = v.machine.toLowerCase();
      const host = Object.values(hosts).find((h) => h.name.toLowerCase() === machine);
      out.add(clientLabel(v.clientId, host?.name ?? null));
    } else out.add(`A terminal on ${v.machine}`);
  }
  return [...out];
}

/**
 * Details' "Runs in" line for a Pi started by hand: the terminal it runs in now, or the one it
 * last ran in after it stopped (until PiFi starts it). Null for a session PiFi holds.
 */
export function runsIn(
  s: WhereSession & Partial<Pick<Session, "place" | "runtime">>,
  hostName: string,
): string | null {
  if (s.external) {
    return s.external.client
      ? `${clientLabel(s.external.client, hostName)} (your terminal)`
      : `Your terminal on ${hostName}`;
  }
  if (s.place && s.runtime !== undefined && !isLiveRuntime(s.runtime)) {
    return `Last run by hand in ${clientLabel(s.place.terminalId, hostName)}`;
  }
  return null;
}
