import {
  type GitHubSource,
  GitHubSourceInput,
  newId,
  PiFiError,
  type Scope,
  type ScopeInput,
  type ScopePatch,
  Scope as ScopeSchema,
} from "@pifi/protocol";
import type { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { LEGACY_SOURCE_ERROR, projectIdsFor } from "../scope-sources.js";
import { requireService } from "../services.js";

function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const keptByGitHub = () => new PiFiError("conflict", "This scope's projects are kept by GitHub");

/** A new source as stored: the input's fields, not synced yet. */
function newSource(input: GitHubSourceInput): GitHubSource {
  const parsed = GitHubSourceInput.parse(input);
  return { kind: "github", ...parsed, login: null, lastSyncedAt: null, lastError: null };
}

function checkName(ctx: CoordinatorContext, name: string, exceptId?: string) {
  const taken = ctx.store.scopes
    .list()
    .some((v) => v.id !== exceptId && v.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new PiFiError("conflict", `A scope named ${name} exists`);
}

function checkSource(ctx: CoordinatorContext, source: GitHubSource) {
  if (source.connectionId) {
    requireService(ctx, "catalog").resolveConnection(source.connectionId);
  } else if (source.enabled) {
    throw new PiFiError("invalid_request", LEGACY_SOURCE_ERROR);
  }
  if (source.follow === "board" && !source.board)
    throw new PiFiError("invalid_request", "Following a board needs a board number");
}

/** Sync a scope's source in the background (the caller does not wait for GitHub). */
export function syncScopeSoon(ctx: CoordinatorContext, scopeId: string): void {
  void requireService(ctx, "scopeSources")
    .sync(scopeId)
    .catch((err: unknown) => ctx.log.warn({ err, scopeId }, "scope sync failed"));
}

/** `POST /api/scopes`, and what `pifi.yaml` creates. Sync a scope with a source after it. */
export function createScope(
  ctx: CoordinatorContext,
  body: z.output<typeof ScopeInput>,
  id?: string,
): Scope {
  const { store } = ctx;
  return store.tx(() => {
    checkName(ctx, body.name);
    const now = store.nowIso();
    const source = body.source ? newSource(body.source) : null;
    if (source) checkSource(ctx, source);
    return store.putScope(
      ScopeSchema.parse({
        id: id ?? newId("scp"),
        name: body.name,
        mode: body.mode ?? "all",
        projectIds: source
          ? projectIdsFor(
              source,
              store.projects.list(),
              requireService(ctx, "catalog").connectionAuthority(source.connectionId),
            )
          : (body.projectIds ?? null),
        hostIds: body.hostIds ?? null,
        sessionIds: [],
        source,
        createdAt: now,
        updatedAt: now,
      }),
    );
  });
}

/** `PATCH /api/scopes/:id`, and what `pifi.yaml` changes. `added` is true when a source was added. */
export function patchScope(
  ctx: CoordinatorContext,
  id: string,
  body: z.output<typeof ScopePatch>,
): { scope: Scope; added: boolean } {
  const { store } = ctx;
  let added = false;
  const scope = store.tx(() => {
    const cur = store.scopes.require(id);
    if (body.name !== undefined) checkName(ctx, body.name, cur.id);
    let source = cur.source;
    if (body.source === null) {
      if (cur.source) {
        for (const i of store.issues.list("scope_id = ?", [cur.id])) store.deleteIssue(i);
      }
      source = null;
    } else if (body.source !== undefined) {
      if (cur.source) {
        source = { ...cur.source, ...defined(body.source) };
      } else {
        const input = GitHubSourceInput.safeParse(body.source);
        if (!input.success)
          throw new PiFiError(
            "invalid_request",
            "A GitHub source needs a GitHub connection and an owner",
          );
        source = newSource(input.data);
        added = true;
      }
      checkSource(ctx, source);
    }
    if (source && body.projectIds !== undefined) throw keptByGitHub();
    const { source: _source, ...fields } = body;
    return store.putScope(
      ScopeSchema.parse({
        ...cur,
        ...defined(fields),
        ...(source && body.source !== undefined
          ? {
              projectIds: projectIdsFor(
                source,
                store.projects.list(),
                requireService(ctx, "catalog").connectionAuthority(source.connectionId),
              ),
            }
          : {}),
        source,
        id: cur.id,
        updatedAt: store.nowIso(),
      }),
    );
  });
  return { scope, added };
}

/** `DELETE /api/scopes/:id`, and what `pifi.yaml` removes. */
export function deleteScope(ctx: CoordinatorContext, id: string): { ok: true; id: string } {
  const { store } = ctx;
  return store.tx(() => {
    const v = store.scopes.require(id);
    // Its clients mirror nothing (never everything) until they are bound again.
    for (const x of store.clients.list("scope_id = ?", [v.id])) {
      store.putClient({ ...x, mirror: "none", scopeId: null });
    }
    for (const i of store.issues.list("scope_id = ?", [v.id])) store.deleteIssue(i);
    store.deleteScope(v.id);
    return { ok: true, id: v.id };
  });
}
