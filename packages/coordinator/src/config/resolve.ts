import type { CatalogConnectionStatus, Host, Profile, Project, Scope } from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { requireService } from "../services.js";

/** Something in the file cannot be applied; nothing of the file is then applied at all. */
export class ConfigProblem extends Error {
  constructor(
    message: string,
    /** Where in the file, such as `automations.uplft workdays.host`. */
    readonly path?: string,
  ) {
    super(message);
    this.name = "ConfigProblem";
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The one of `items` named `name` (exact, else ignoring case), none, or a problem when several. */
function named<T extends { id: string }>(
  items: T[],
  nameOf: (item: T) => string,
  name: string,
  what: string,
  prefer: ReadonlySet<string> = new Set(),
): T | undefined {
  let found = items.filter((i) => nameOf(i) === name);
  if (found.length === 0) found = items.filter((i) => same(nameOf(i), name));
  if (found.length > 1) {
    const mine = found.filter((i) => prefer.has(i.id));
    if (mine.length === 1) return mine[0];
    throw new ConfigProblem(`There is more than one ${what} named "${name}"; rename one of them`);
  }
  return found[0];
}

/** Names in the file to the things they stand for, looked up in the store as it is at that step. */
export class Names {
  /** Things the file declared before: a name that matches several prefers these. */
  constructor(
    private readonly ctx: CoordinatorContext,
    private readonly before: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ) {}

  private preferred(kind: string): ReadonlySet<string> {
    return this.before.get(kind) ?? new Set();
  }

  /** A host that is enrolled (not revoked), by name. */
  hostIfAny(name: string): Host | undefined {
    const hosts = this.ctx.store.hosts.list().filter((h) => !h.revokedAt);
    return named(hosts, (h) => h.name, name, "host");
  }

  host(name: string, path: string): Host {
    const host = this.hostIfAny(name);
    if (!host) throw new ConfigProblem(`There is no host named "${name}"`, path);
    return host;
  }

  profileIfAny(name: string): Profile | undefined {
    return named(
      this.ctx.store.profiles.list(),
      (p) => p.name,
      name,
      "profile",
      this.preferred("profile"),
    );
  }

  profile(name: string, path: string): Profile {
    const profile = this.profileIfAny(name);
    if (!profile) throw new ConfigProblem(`There is no profile named "${name}"`, path);
    return profile;
  }

  scopeIfAny(name: string): Scope | undefined {
    return named(
      this.ctx.store.scopes.list(),
      (s) => s.name,
      name,
      "scope",
      this.preferred("scope"),
    );
  }

  scope(name: string, path: string): Scope {
    const scope = this.scopeIfAny(name);
    if (!scope) throw new ConfigProblem(`There is no scope named "${name}"`, path);
    return scope;
  }

  /** A project by `owner/repo` (as the Git provider names it), else by a unique project name. */
  projectIfAny(fullName: string): Project | undefined {
    const projects = this.ctx.store.projects.list();
    const byRepo = projects.filter(
      (p) => p.catalog?.fullName && same(p.catalog.fullName, fullName),
    );
    if (byRepo.length === 1) return byRepo[0];
    if (byRepo.length > 1) {
      throw new ConfigProblem(`There is more than one project for ${fullName}`);
    }
    const byName = projects.filter((p) => same(p.name, fullName));
    return byName.length === 1 ? byName[0] : undefined;
  }

  project(fullName: string, path: string): Project {
    const project = this.projectIfAny(fullName);
    if (!project) throw new ConfigProblem(`There is no project ${fullName}`, path);
    return project;
  }

  /** A Git provider connection as `<kind>:<account>`, such as `pat:octocat`. */
  connection(ref: string, path: string): CatalogConnectionStatus {
    const catalog = requireService(this.ctx, "catalog");
    const [kind, ...rest] = ref.split(":");
    const account = rest.join(":");
    const live = catalog.status().connections;
    const found = live.filter((c) => c.kind === kind && same(c.account, account));
    if (found.length === 1) return found[0]!;
    const known = live.map((c) => `${c.kind}:${c.account}`).join(", ") || "none";
    throw new ConfigProblem(
      found.length > 1
        ? `More than one connection is ${ref}`
        : `There is no connection ${ref} (connected: ${known})`,
      path,
    );
  }

  /** `<kind>:<account>` for a connection id, as the export writes it. */
  connectionRef(id: string | null | undefined): string | null {
    if (!id) return null;
    const c = requireService(this.ctx, "catalog")
      .status()
      .connections.find((x) => x.id === id);
    return c ? `${c.kind}:${c.account}` : null;
  }
}

export { named };
