import { hostname } from "node:os";
import type { Client, ClientBindingInput, Project, Scope } from "@pifi/protocol";
import { clientOpen, findScope } from "@pifi/protocol";
import { type ApiClient, ApiRequestError } from "@pifi/terminal";
import { CliError, type ConnectionFlags } from "../config.js";
import { ago, type Ctx, connect, printList } from "../context.js";
import { isUnknownRoute } from "../mirror/binding.js";
import { resolveProject } from "./work.js";

export interface ClientFlags extends ConnectionFlags {
  json?: boolean;
  scope?: string;
  /** Hidden: the old name of `--scope`. */
  view?: string;
  all?: boolean;
  none?: boolean;
  /** Mirror one project: the scope of just that project, created when missing. */
  project?: string;
  /** Leave a client whose binding is already recorded as it is. */
  ifUnbound?: boolean;
}

/** Every client (terminal multiplexer sessions) the coordinator knows. */
export function listClients(api: ApiClient): Promise<Client[]> {
  return api.get<Client[]>("/api/clients");
}

/** What a client mirrors, for a table. */
export function mirrorText(t: Client, scopes: Scope[]): string {
  if (t.mirror === "all") return "everything";
  if (t.mirror === "scope")
    return `scope ${scopes.find((v) => v.id === t.scopeId)?.name ?? t.scopeId}`;
  return t.bindingSetAt ? "nothing" : "nothing (not recorded)";
}

/**
 * A client id from what was typed: an id (`herdr:work@mac`), `<kind>:<name>` on this machine,
 * or the name of exactly one known client.
 */
export function resolveClientRef(ref: string, known: Client[], machine = hostname()): string {
  if (/^[a-z][a-z0-9-]*:.+@[^@]+$/.test(ref)) return ref;
  if (/^[a-z][a-z0-9-]*:[^@]+$/.test(ref)) return `${ref}@${machine}`;
  const named = known.filter((t) => t.name === ref);
  const here = named.filter((t) => t.machine === machine);
  const pick = here.length === 1 ? here : named;
  if (pick.length === 1) return pick[0]!.id;
  if (pick.length > 1) {
    throw new CliError(`"${ref}" names several clients: ${pick.map((t) => t.id).join(", ")}`);
  }
  throw new CliError(
    `Unknown client "${ref}". Give it as <kind>:<session> (on this machine) or <kind>:<session>@<machine>`,
  );
}

/** The binding the flags ask for (exactly one of --scope, --project, --all, --none). */
export async function bindingFromFlags(
  api: ApiClient,
  flags: Pick<ClientFlags, "scope" | "view" | "all" | "none" | "project">,
): Promise<ClientBindingInput> {
  const ref = flags.scope ?? flags.view;
  const chosen = [ref !== undefined, flags.project !== undefined, !!flags.all, !!flags.none].filter(
    Boolean,
  ).length;
  if (chosen !== 1)
    throw new CliError("Choose one of --scope <name>, --project <name>, --all or --none");
  if (flags.all) return { mirror: "all" };
  if (flags.none) return { mirror: "none" };
  if (flags.project !== undefined) {
    return { mirror: "scope", scopeId: (await projectScope(api, flags.project)).id };
  }
  const scopes = await api.get<Scope[]>("/api/scopes");
  const v = findScope(scopes, ref!);
  if (!v) {
    const known = scopes.map((x) => x.name).join(", ") || "none";
    throw new CliError(`Unknown scope "${ref}". Scopes: ${known}`);
  }
  return { mirror: "scope", scopeId: v.id };
}

/** Whether a scope is exactly one project: every session of it, on any host, not fed by GitHub. */
export function isProjectScope(s: Scope, projectId: string): boolean {
  return (
    s.source === null &&
    s.mode === "all" &&
    s.hostIds === null &&
    s.projectIds?.length === 1 &&
    s.projectIds[0] === projectId
  );
}

/**
 * The scope that mirrors one project (by id or name): the oldest scope of just that project, else
 * a new one named after it.
 */
export async function projectScope(api: ApiClient, ref: string): Promise<Scope> {
  const project: Project = await resolveProject(api, ref);
  const scopes = await api.get<Scope[]>("/api/scopes");
  const found = scopes.find((s) => isProjectScope(s, project.id));
  if (found) return found;
  const name = project.name.slice(0, 60);
  try {
    return await api.post<Scope>("/api/scopes", { name, projectIds: [project.id] });
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === "conflict") {
      throw new CliError(
        `A scope named "${name}" exists but is not just project ${project.name}: bind it with --scope, or rename it`,
      );
    }
    throw err;
  }
}

/**
 * Record what a client mirrors, as the flags ask. With `--if-unbound`, a client whose binding is
 * already recorded is left as it is (null), before any scope is looked up or created.
 */
export async function bindClient(
  api: ApiClient,
  id: string,
  flags: Pick<ClientFlags, "scope" | "view" | "all" | "none" | "project" | "ifUnbound">,
  known?: Client[],
): Promise<Client | null> {
  if (flags.ifUnbound) {
    const clients = known ?? (await listClients(api));
    if (clients.find((t) => t.id === id)?.bindingSetAt) return null;
  }
  return recordBinding(api, id, await bindingFromFlags(api, flags));
}

/** Record what a client mirrors. */
export async function recordBinding(
  api: ApiClient,
  id: string,
  binding: ClientBindingInput,
): Promise<Client> {
  try {
    return await api.request<Client>(
      "PUT",
      `/api/clients/${encodeURIComponent(id)}/binding`,
      binding,
    );
  } catch (err) {
    if (isUnknownRoute(err)) {
      throw new CliError(
        "This coordinator is older than this CLI and has no clients: upgrade the coordinator",
      );
    }
    throw err;
  }
}

/** `pifi clients list` */
export async function clientsList(ctx: Ctx, flags: ClientFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const [clients, scopes] = await Promise.all([listClients(api), api.get<Scope[]>("/api/scopes")]);
  printList(
    ctx,
    flags.json,
    clients,
    ["CLIENT", "MIRRORS", "TABS", "DAEMON"],
    clients.map((t) => [
      t.id,
      mirrorText(t, scopes),
      String(t.shows?.length ?? 0),
      clientOpen(t) ? `seen ${ago(t.lastSeenAt)}` : "not running",
    ]),
    "No clients yet: start a herdr, tmux, Zellij or Rex session with the PiFi module.",
  );
}

/** `pifi clients bind <client> --scope <name> | --project <name> | --all | --none` */
export async function clientsBind(ctx: Ctx, ref: string, flags: ClientFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const known = await listClients(api).catch(() => undefined);
  const id = resolveClientRef(ref, known ?? []);
  const t = await bindClient(api, id, flags, known);
  if (!t) {
    ctx.out(`${id} already has a binding; left as it is`);
    return;
  }
  const scopes = await api.get<Scope[]>("/api/scopes");
  ctx.out(`${t.id} mirrors ${mirrorText(t, scopes)}`);
}

/** `pifi clients forget <client>`: drop a client and its binding. */
export async function clientsForget(ctx: Ctx, ref: string, flags: ClientFlags): Promise<void> {
  const { api } = connect(ctx, flags);
  const id = resolveClientRef(ref, await listClients(api));
  await api.request("DELETE", `/api/clients/${encodeURIComponent(id)}`);
  ctx.out(`Forgot ${id}`);
}
