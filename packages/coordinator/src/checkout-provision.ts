import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import {
  type CatalogRepository,
  CheckoutInfo,
  CheckoutLocateResult,
  CheckoutPreviewResult,
  type EventEnvelope,
  type Host,
  PiFiError,
  type Project,
  type Session,
} from "@pifi/protocol";
import type { CoordinatorContext } from "./context.js";
import { isLoopbackUrl } from "./owner.js";
import { getService } from "./services.js";
import { requireConnected } from "./sessions/service.js";
import {
  inspectCheckout,
  recordInspectedCheckout,
  refreshCheckoutWorkspaces,
} from "./workspaces.js";

const PREVIEW_MS = 5 * 60_000;
const PREVIEW_LIMIT = 1024;
const INSPECT_MS = 10_000;
const CLONE_MS = 5 * 60_000;
const LOCATE_LIMIT = 16;
const RECONCILE_MS = 60_000;
const RECONCILE_LIMIT = 8;
const RECONCILE_CONCURRENCY = 2;
const RETRY_MS = 10 * 60_000;
const RETRY_LIMIT = 1024;
const PROJECT_SOURCE = "Projects come from your Git provider.";

type Repository = { project: Project; connectionId: string; repo: CatalogRepository };
type UnassignedPath = { hostId: string; cwd: string; updatedAt: string; session?: Session };
const pathKey = (hostId: string, cwd: string) => JSON.stringify([hostId, cwd]);

function eligibleImport(s: Session): boolean {
  return (
    s.provenance === "imported" &&
    !s.archivedAt &&
    !s.projectId &&
    !s.workspaceId &&
    !s.taskId &&
    !s.runId
  );
}
type Target = { path: string; root: string } & (
  | { action: "reuse"; info: CheckoutInfo; registered: boolean }
  | { action: "clone" }
  | { action: "collision" }
);
type Prepared = {
  deviceId: string;
  projectId: string;
  hostId: string;
  checkoutRoot: string | null;
  repository: CatalogRepository;
  folderName: string;
  expires: number;
  target: Exclude<Target, { action: "collision" }>;
};

function absolute(path: string) {
  return !path.includes("\0") && posix.isAbsolute(path) && posix.resolve(path) === path;
}

function contains(directory: string, path: string) {
  return (
    absolute(directory) &&
    absolute(path) &&
    (directory === "/" || path === directory || path.startsWith(`${directory}/`))
  );
}

function inspected(info: CheckoutInfo): CheckoutInfo {
  if (!absolute(info.root) || !absolute(info.commonDir) || !info.defaultBranch) {
    throw new PiFiError("conflict", "The host did not report a usable checkout");
  }
  return info;
}

function sameRepository(a: CatalogRepository, b: CatalogRepository) {
  return (
    a.authority === b.authority &&
    a.externalId === b.externalId &&
    a.cloneUrl === b.cloneUrl &&
    a.defaultBranch === b.defaultBranch
  );
}

function changed() {
  return new PiFiError(
    "conflict",
    "The checkout preview changed. Check checkout status and preview again.",
  );
}

function unknownCheckout(err: unknown): err is PiFiError {
  return (
    err instanceof PiFiError &&
    !!err.details &&
    typeof err.details === "object" &&
    "checkCheckoutStatus" in err.details &&
    err.details.checkCheckoutStatus === true
  );
}

export class CheckoutProvisionService {
  private readonly previews = new Map<string, Prepared>();
  private readonly destinations = new Set<string>();
  private readonly locating = new Set<string>();
  private readonly retries = new Map<string, { hostId: string; after: number }>();
  private readonly listed = new Map<string, string>();
  private interval?: ReturnType<typeof setInterval>;
  private debounce?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private reconciling = false;
  private cursor?: string;
  private recentPending = true;
  private budgetAt = -Infinity;
  private budget = RECONCILE_LIMIT;

  constructor(private readonly ctx: CoordinatorContext) {}

  private readonly onHostConnected = ({ hostId }: { hostId: string }) => {
    for (const [key, retry] of this.retries) if (retry.hostId === hostId) this.retries.delete(key);
    this.scheduleReconcile();
  };

  private readonly onEvent = (ev: EventEnvelope) => {
    if (ev.type !== "project.updated") return;
    if (this.noteListed(ev.data as Project)) {
      this.retries.clear();
      this.scheduleReconcile();
    }
  };

  private noteListed(project: Project): boolean {
    if (project.catalog?.state !== "listed") {
      this.listed.delete(project.id);
      return false;
    }
    const identity = JSON.stringify([
      project.catalog.authority,
      project.catalog.externalId,
      project.repoIdentity,
    ]);
    if (this.listed.get(project.id) === identity) return false;
    this.listed.set(project.id, identity);
    return true;
  }

  start(): void {
    if (this.interval) return;
    this.stopped = false;
    for (const project of this.ctx.store.projects.list()) this.noteListed(project);
    this.ctx.hub.on("host.connected", this.onHostConnected);
    this.ctx.hub.on("event", this.onEvent);
    this.interval = setInterval(() => this.scheduleReconcile(), RECONCILE_MS);
    this.interval.unref();
    this.scheduleReconcile();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.interval);
    clearTimeout(this.debounce);
    this.interval = undefined;
    this.debounce = undefined;
    this.ctx.hub.off("host.connected", this.onHostConnected);
    this.ctx.hub.off("event", this.onEvent);
    this.listed.clear();
  }

  private scheduleReconcile(): void {
    if (this.stopped || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      void this.reconcileUnassigned().catch((err: unknown) => {
        this.ctx.log.warn({ err }, "Checkout attribution reconciliation failed");
      });
    }, 2_000);
    this.debounce.unref();
  }

  private catalog() {
    const catalog = getService(this.ctx, "catalog");
    if (!catalog)
      throw new PiFiError("unsupported_capability", "Git provider catalog is unavailable");
    return catalog;
  }

  private repository(projectId: string): Repository {
    const catalog = this.catalog();
    const project = catalog.requireListedProject(projectId);
    return { project, ...catalog.repository(project) };
  }

  private host(hostId: string): Host {
    const host = this.ctx.store.hosts.require(hostId);
    if (host.revokedAt) throw new PiFiError("forbidden", "This host was revoked");
    requireConnected(this.ctx, hostId);
    return host;
  }

  private requireProvision(hostId: string) {
    if (!this.ctx.hostHub.supportsCheckoutProvision(hostId)) {
      throw new PiFiError(
        "unsupported_capability",
        "Update the host agent to prepare a checkout, or attach an existing checkout by path",
      );
    }
  }

  private requireSecureGrantTransport() {
    const url = new URL(this.ctx.config.publicUrl);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackUrl(url.href))) {
      throw new PiFiError(
        "unsupported_capability",
        "Configure HTTPS before using this coordinator to clone repositories",
      );
    }
  }

  private assertCurrent(initial: Repository, hostId: string) {
    this.host(hostId);
    const current = this.repository(initial.project.id);
    if (!sameRepository(initial.repo, current.repo)) throw changed();
    return current;
  }

  private current(preview: Prepared): Repository {
    const host = this.host(preview.hostId);
    const current = this.repository(preview.projectId);
    if (
      (host.checkoutRoot ?? null) !== preview.checkoutRoot ||
      !sameRepository(preview.repository, current.repo)
    ) {
      throw changed();
    }
    if (preview.target.action !== "reuse" || !preview.target.registered)
      this.requireProvision(host.id);
    return current;
  }

  private async locate(hostId: string, cwd: string) {
    const raw = await this.ctx.hostHub.request(
      hostId,
      { type: "checkout.locate", cwd },
      { timeoutMs: INSPECT_MS },
    );
    const located = CheckoutLocateResult.parse(raw);
    if (!located || !contains(located.worktreePath, cwd)) return null;
    return { ...located, checkout: inspected(located.checkout) };
  }

  private async inspect(hostId: string, path: string) {
    if (absolute(path) && this.ctx.hostHub.supportsCheckoutProvision(hostId)) {
      const result = await this.locate(hostId, path);
      if (!result)
        throw new PiFiError("not_a_git_repo", "The path is not in an available checkout");
      return result.checkout;
    }
    return inspected(await inspectCheckout(this.ctx, hostId, path));
  }

  private ownerAt(hostId: string, path: string) {
    return this.ctx.store.checkouts.list("host_id = ? AND path = ?", [hostId, path])[0];
  }

  private async target(host: Host, project: Project, folderName: string): Promise<Target> {
    const catalog = this.catalog();
    const { id, checkoutRoot } = host;
    for (const checkout of this.ctx.store.checkouts.list("host_id = ? AND project_id = ?", [
      id,
      project.id,
    ])) {
      try {
        const info = await this.inspect(id, checkout.path);
        if (
          info.root === checkout.path &&
          (await catalog.matchesRemote(project, info.repoIdentity))
        ) {
          return {
            action: "reuse",
            path: info.root,
            root: posix.dirname(info.root),
            info,
            registered: true,
          };
        }
      } catch (err) {
        if (!(err instanceof PiFiError) || !["not_a_git_repo", "not_found"].includes(err.code))
          throw err;
      }
    }
    this.requireProvision(id);
    if (!checkoutRoot)
      throw new PiFiError(
        "conflict",
        "Set a Checkout location for this host or attach an existing checkout by path",
      );
    if (/[\\/\0]/.test(folderName) || [".", "..", ".git"].includes(folderName.toLowerCase())) {
      throw new PiFiError("invalid_request", "Choose a single checkout folder name");
    }
    const raw = await this.ctx.hostHub.request(
      id,
      { type: "checkout.preview", root: checkoutRoot, folderName },
      { timeoutMs: INSPECT_MS },
    );
    const { root, path, state, checkout: info } = CheckoutPreviewResult.parse(raw);
    if (!absolute(root) || !absolute(path) || posix.join(root, folderName) !== path) {
      throw new PiFiError("conflict", "Host reported a checkout outside the configured location");
    }
    const owner = this.ownerAt(id, path);
    if (owner && owner.projectId !== project.id) return { action: "collision", path, root };
    if (state === "missing") return { action: "clone", path, root };
    if (
      state === "existing" &&
      info?.root === path &&
      (await catalog.matchesRemote(project, info.repoIdentity))
    ) {
      return { action: "reuse", path, root, info: inspected(info), registered: false };
    }
    return { action: "collision", path, root };
  }

  private prunePreviews(now: number) {
    for (const [id, value] of this.previews) if (value.expires <= now) this.previews.delete(id);
  }

  async preview(deviceId: string, projectId: string, hostId: string, folderName?: string) {
    const initial = this.repository(projectId);
    const host = this.host(hostId);
    const name = folderName ?? initial.repo.name;
    const target = await this.target(host, initial.project, name);
    this.assertCurrent(initial, hostId);
    if ((this.host(hostId).checkoutRoot ?? null) !== (host.checkoutRoot ?? null)) throw changed();
    if (target.action === "collision") return { action: target.action, path: target.path };
    if (target.action === "clone") {
      this.requireSecureGrantTransport();
      if (!initial.repo.defaultBranch)
        throw new PiFiError("conflict", "No default branch to start work on");
    }
    const now = this.ctx.store.now().getTime();
    this.prunePreviews(now);
    if (this.previews.size >= PREVIEW_LIMIT)
      this.previews.delete(this.previews.keys().next().value!);
    const previewId = randomBytes(32).toString("base64url");
    this.previews.set(previewId, {
      deviceId,
      projectId,
      hostId,
      folderName: name,
      repository: initial.repo,
      checkoutRoot: host.checkoutRoot ?? null,
      expires: now + PREVIEW_MS,
      target,
    });
    return { action: target.action, path: target.path, previewId };
  }

  private async atDestination<T>(hostId: string, path: string, act: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([hostId, path]);
    if (this.destinations.has(key))
      throw new PiFiError("conflict", "Checkout preparation is already in progress at this path");
    this.destinations.add(key);
    try {
      return await act();
    } finally {
      this.destinations.delete(key);
    }
  }

  async provision(deviceId: string, projectId: string, previewId: string) {
    this.prunePreviews(this.ctx.store.now().getTime());
    const preview = this.previews.get(previewId);
    if (!preview || preview.deviceId !== deviceId || preview.projectId !== projectId) {
      throw new PiFiError("conflict", "The checkout preview is invalid or expired. Preview again.");
    }
    this.previews.delete(previewId);
    const { hostId, target: expected } = preview;
    return this.atDestination(hostId, expected.path, async () => {
      const initial = this.current(preview);
      const actual = await this.target(this.host(hostId), initial.project, preview.folderName);
      if (
        actual.action === "collision" ||
        actual.action !== expected.action ||
        actual.path !== expected.path ||
        actual.root !== expected.root
      )
        throw changed();
      if (
        actual.action === "reuse" &&
        expected.action === "reuse" &&
        (actual.registered !== expected.registered ||
          actual.info.commonDir !== expected.info.commonDir)
      )
        throw changed();
      const info =
        actual.action === "reuse" ? actual.info : await this.clone(preview, this.current(preview));
      const current = this.current(preview);
      const checkout = recordInspectedCheckout(this.ctx, current.project.id, hostId, info);
      let workspaces: Awaited<ReturnType<typeof refreshCheckoutWorkspaces>>;
      try {
        workspaces = await refreshCheckoutWorkspaces(this.ctx, checkout, {
          beforeRecord: () => this.current(preview),
          requiredWorktreePath: checkout.path,
        });
      } catch {
        throw new PiFiError(
          "conflict",
          "Checkout is present, but workspace discovery failed. Check checkout status and try discovery again.",
          {
            path: checkout.path,
            checkCheckoutStatus: true,
          },
        );
      }
      return { checkout, workspaces };
    });
  }

  private async clone(preview: Prepared, initial: Repository): Promise<CheckoutInfo> {
    this.requireSecureGrantTransport();
    const catalog = this.catalog();
    const grant = await catalog.grant(initial.project);
    let uncertain = false;
    try {
      // Issuing the grant is asynchronous: refresh membership, capability and location before send.
      const current = this.current(preview);
      if (initial.connectionId !== current.connectionId || !preview.checkoutRoot) throw changed();
      if (Date.parse(grant.expiresAt) <= this.ctx.store.now().getTime()) {
        throw new PiFiError("conflict", "Checkout authorization expired. Preview again.");
      }
      this.requireSecureGrantTransport();
      const owner = this.ownerAt(preview.hostId, preview.target.path);
      if (owner && owner.projectId !== preview.projectId) throw changed();
      const receipt = await this.ctx.hostHub
        .send(
          preview.hostId,
          {
            type: "checkout.provision",
            root: preview.checkoutRoot,
            folderName: preview.folderName,
            expectedPath: preview.target.path,
            cloneUrl: current.repo.cloneUrl,
            grant,
          },
          { timeoutMs: CLONE_MS },
        )
        .catch((err: unknown) => {
          // No receipt and a possible send: leave the in-flight grant alone and let it expire.
          if (!unknownCheckout(err)) throw err;
          uncertain = true;
          throw new PiFiError(err.code, err.message, {
            path: preview.target.path,
            checkCheckoutStatus: true,
          });
        });
      if (!receipt.ok) {
        const noDefaultBranch = receipt.error.message === "No default branch to start work on";
        throw new PiFiError(
          receipt.error.code,
          noDefaultBranch
            ? receipt.error.message
            : "The host could not prepare the clone. Check checkout status before retrying.",
          {
            path: preview.target.path,
            checkCheckoutStatus: true,
          },
        );
      }
      const info = CheckoutInfo.safeParse(receipt.result);
      if (
        !info.success ||
        Object.values(info.data).some((value) => value.includes(grant.token)) ||
        info.data.root !== preview.target.path ||
        info.data.repoIdentity.toLowerCase() !== current.repo.webUrl.toLowerCase()
      ) {
        throw new PiFiError(
          "repo_mismatch",
          "The host did not report the expected checkout. Check checkout status before retrying.",
          {
            path: preview.target.path,
            checkCheckoutStatus: true,
          },
        );
      }
      return inspected(info.data);
    } finally {
      if (!uncertain) {
        try {
          await catalog.provider?.releaseGrant(grant.token);
        } catch {
          this.ctx.log.warn("Could not release the clone grant; it will expire");
        }
      }
    }
  }

  private async matchListed(info: CheckoutInfo): Promise<Repository | null> {
    const catalog = this.catalog();
    const direct = this.ctx.store.projects.list(
      "json_extract(json, '$.catalog.state') = 'listed' AND lower(repo_identity) = lower(?)",
      [info.repoIdentity],
    );
    if (direct.length > 1) return null;
    if (direct.length === 1) {
      const candidate = this.repository(direct[0]!.id);
      return (await catalog.matchesRemote(candidate.project, info.repoIdentity)) ? candidate : null;
    }
    if (!catalog.provider) return null;
    // A provider resolves one URL to one immutable ID, not once per project in an installation.
    for (const { id, state } of catalog.status().connections) {
      if (state !== "ready" && state !== "stale") continue;
      const externalId = await catalog.provider
        .resolveRemote(id, info.repoIdentity)
        .catch(() => null);
      if (!externalId) continue;
      const matches = this.ctx.store.projects.list(
        "json_extract(json, '$.catalog.state') = 'listed' AND json_extract(json, '$.catalog.authority') = ? AND json_extract(json, '$.catalog.externalId') = ?",
        [catalog.provider.authority, externalId],
      );
      return matches.length === 1 ? this.repository(matches[0]!.id) : null;
    }
    return null;
  }

  private record(
    initial: Repository,
    hostId: string,
    info: CheckoutInfo,
    requiredWorktreePath?: string,
    guard?: () => void,
  ) {
    return this.atDestination(hostId, info.root, async () => {
      guard?.();
      const current = this.assertCurrent(initial, hostId);
      const checkout = recordInspectedCheckout(this.ctx, current.project.id, hostId, info);
      this.ctx.ledger.invalidateAttribution(hostId);
      const workspaces = await refreshCheckoutWorkspaces(this.ctx, checkout, {
        beforeRecord: () => {
          guard?.();
          this.assertCurrent(initial, hostId);
        },
        requiredWorktreePath,
      });
      this.ctx.ledger.invalidateAttribution(hostId);
      return { checkout, workspaces };
    });
  }

  async attach(projectId: string, hostId: string, path: string) {
    const initial = this.repository(projectId);
    this.host(hostId);
    const info = await this.inspect(hostId, path);
    if (!(await this.catalog().matchesRemote(initial.project, info.repoIdentity))) {
      throw new PiFiError(
        "repo_mismatch",
        "The checkout's origin does not match the listed repository",
      );
    }
    return this.record(initial, hostId, info);
  }

  async attachFromLegacyCreate(hostId: string, path: string): Promise<Project> {
    try {
      this.host(hostId);
      const info = await this.inspect(hostId, path);
      const initial = await this.matchListed(info);
      if (initial) {
        return await this.atDestination(hostId, info.root, async () => {
          const current = this.assertCurrent(initial, hostId);
          const checkout = recordInspectedCheckout(this.ctx, current.project.id, hostId, info);
          // Keep the old response available if discovery, but not attachment, fails.
          await refreshCheckoutWorkspaces(this.ctx, checkout, {
            beforeRecord: () => this.assertCurrent(current, hostId),
          }).catch(() => {
            this.ctx.log.warn(
              { checkoutId: checkout.id },
              "Workspace discovery failed for attached checkout",
            );
          });
          return this.assertCurrent(current, hostId).project;
        });
      }
    } catch {
      // The retired path cannot select a new repo or resolve an ambiguous attachment.
    }
    throw new PiFiError("conflict", PROJECT_SOURCE);
  }

  private async locateListed(hostId: string, cwd: string) {
    const located = await this.locate(hostId, cwd);
    if (!located || this.stopped) return null;
    const candidate = await this.matchListed(located.checkout);
    return candidate ? { ...located, candidate } : null;
  }

  private canLocate(hostId: string, cwd: string): boolean {
    return (
      !this.stopped &&
      cwd.length <= 4096 &&
      absolute(cwd) &&
      !this.locating.has(pathKey(hostId, cwd)) &&
      this.ctx.hostHub.supportsCheckoutProvision(hostId)
    );
  }

  async adoptImported(session: Session): Promise<void> {
    if (!eligibleImport(session)) return;
    await this.reconcilePath({
      hostId: session.hostId,
      cwd: session.cwd,
      updatedAt: session.lastActivityAt,
      session,
    });
  }

  private async reconcilePath(path: UnassignedPath): Promise<boolean> {
    const { hostId, cwd, session } = path;
    const key = pathKey(hostId, cwd);
    if (!this.canLocate(hostId, cwd) || this.locating.size >= LOCATE_LIMIT) return false;
    this.locating.add(key);
    try {
      const match = await this.locateListed(hostId, cwd);
      if (!match || this.stopped) return false;
      if (session) {
        const guard = () => {
          const current = this.ctx.store.sessions.get(session.id);
          if (
            this.stopped ||
            !current ||
            current.hostId !== hostId ||
            current.cwd !== cwd ||
            !eligibleImport(current)
          )
            throw changed();
        };
        await this.record(match.candidate, hostId, match.checkout, match.worktreePath, guard);
        return true;
      }
      const current = this.assertCurrent(match.candidate, hostId);
      if (!this.ctx.ledger.rows.fillProject(hostId, cwd, current.project.id)) return false;
      this.ctx.ledger.invalidateAttribution(hostId);
      return true;
    } catch {
      // Offline, unresolved and ambiguous origins leave the work projectless.
      return false;
    } finally {
      this.locating.delete(key);
    }
  }

  async reconcileUnassigned(): Promise<void> {
    if (this.stopped || this.reconciling) return;
    this.reconciling = true;
    try {
      const now = this.ctx.store.now().getTime();
      if (now - this.budgetAt >= RECONCILE_MS || now < this.budgetAt) {
        this.budgetAt = now;
        this.budget = RECONCILE_LIMIT;
        this.recentPending = true;
      }
      for (const [key, retry] of this.retries) if (retry.after <= now) this.retries.delete(key);
      const ledger = this.ctx.ledger;
      ledger.resolveKnownPaths();
      if (!this.budget || !getService(this.ctx, "catalog")?.provider) return;
      const candidates = new Map<string, UnassignedPath>();
      const add = (p: UnassignedPath) => {
        const key = pathKey(p.hostId, p.cwd);
        if (!candidates.has(key) && !this.retries.has(key) && this.canLocate(p.hostId, p.cwd))
          candidates.set(key, p);
      };
      for (const session of this.ctx.store.sessions.list(
        "archived_at IS NULL AND project_id IS NULL AND workspace_id IS NULL AND task_id IS NULL",
        [],
        "last_activity_at DESC, id",
      )) {
        if (eligibleImport(session))
          add({
            hostId: session.hostId,
            cwd: session.cwd,
            updatedAt: session.lastActivityAt,
            session,
          });
      }
      for (const p of ledger.rows.unassignedPaths()) {
        if (!ledger.resolve(p.hostId, p.cwd, "").projectId) add(p);
      }
      const keys = [...candidates.keys()].sort();
      const selected: string[] = [];
      if (this.recentPending && keys.length) {
        this.recentPending = false;
        const newest = keys.reduce((a, b) =>
          candidates.get(b)!.updatedAt > candidates.get(a)!.updatedAt ? b : a,
        );
        selected.push(newest);
      }
      const after = this.cursor;
      const index = after === undefined ? 0 : keys.findIndex((key) => key > after);
      const start = Math.max(index, 0);
      for (let i = 0; i < keys.length && selected.length < this.budget; i++) {
        const key = keys[(start + i) % keys.length]!;
        this.cursor = key;
        if (!selected.includes(key)) selected.push(key);
      }
      this.budget -= selected.length;
      for (let i = 0; i < selected.length && !this.stopped; i += RECONCILE_CONCURRENCY) {
        await Promise.all(
          selected.slice(i, i + RECONCILE_CONCURRENCY).map(async (key) => {
            const path = candidates.get(key)!;
            if ((await this.reconcilePath(path)) || this.stopped) return;
            this.retries.set(key, {
              hostId: path.hostId,
              after: this.ctx.store.now().getTime() + RETRY_MS,
            });
            if (this.retries.size > RETRY_LIMIT)
              this.retries.delete(this.retries.keys().next().value!);
          }),
        );
      }
    } finally {
      this.reconciling = false;
    }
  }
}
