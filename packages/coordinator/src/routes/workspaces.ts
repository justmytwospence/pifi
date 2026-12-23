import {
  CreateWorkspaceRequest,
  DiffRev,
  GraphScope,
  type HostCommand,
  PiFiError,
  RemoveWorkspaceRequest,
  WORKSPACE_ACTIONS_FEATURE,
  WORKSPACE_EDIT_FEATURE,
  WORKSPACE_SEARCH_FEATURE,
  type Workspace,
  WorkspaceActionRun,
  WorkspaceActionRunBody,
  WorkspaceActionStartBody,
  WorkspaceActionStarted,
  WorkspaceActionsResult,
  type WorkspaceActionTarget,
  WorkspaceSearchBody,
  WorkspaceSearchResult,
  type WorkspaceTools,
  WorkspaceWriteBody,
  WorkspaceWriteResult,
  type WorktreeTarget,
} from "@pifi/protocol";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { CoordinatorContext } from "../context.js";
import { deviceOf, parse, requirePerson } from "../http.js";
import { requireService } from "../services.js";
import { createWorkspace, requireConnected } from "../sessions/service.js";
import { baseFor, refreshWorkspaceStatus, removeWorkspace } from "../workspaces.js";

const ListQuery = z.object({
  projectId: z.string().optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
});
const DiffQuery = z.object({ file: z.string().optional(), rev: DiffRev.optional() });
const GraphQuery = z.object({
  scope: GraphScope.default("branch"),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  file: z.string().min(1).max(4096).optional(),
});
const CommitsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const FilesQuery = z.object({ dir: z.string().default("") });
const FileQuery = z.object({ path: z.string().min(1) });

export function registerWorkspaceRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  app.get("/api/workspaces", async (req) => {
    const q = parse(ListQuery, req.query, "query");
    const where: string[] = [];
    const params: string[] = [];
    if (q.projectId) {
      where.push("project_id = ?");
      params.push(q.projectId);
    }
    if (q.includeArchived !== "true") where.push("archived_at IS NULL");
    return ctx.store.workspaces.list(where.join(" AND ") || undefined, params);
  });

  app.get("/api/workspaces/:id", async (req) =>
    ctx.store.workspaces.require((req.params as { id: string }).id),
  );

  app.post("/api/workspaces", async (req, reply) => {
    const body = parse(CreateWorkspaceRequest, req.body);
    const checkout = ctx.store.checkouts.require(body.checkoutId);
    const ws = await createWorkspace(ctx, checkout, body.branch, body.base);
    return reply.code(201).send(ws);
  });

  /** Remove the landed worktrees now (no grace), of one project or all. */
  app.post("/api/workspaces/remove-landed", async (req) => {
    const body = parse(z.object({ projectId: z.string().optional() }), req.body ?? {});
    const removed = await requireService(ctx, "workspaceLifecycle").removeLandedNow(body.projectId);
    return { removed };
  });

  /** Remove a worktree. Dirty/unmerged need explicit force flags; never deletes the branch. */
  app.post("/api/workspaces/:id/remove", async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(RemoveWorkspaceRequest, req.body);
    await removeWorkspace(ctx, id, { force: body.force });
    return { ok: true, id };
  });

  app.post("/api/workspaces/:id/refresh", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    requireConnected(ctx, ws.hostId);
    return refreshWorkspaceStatus(ctx, ws);
  });

  app.get("/api/workspaces/:id/diff", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const q = parse(DiffQuery, req.query, "query");
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, {
      type: "workspace.diff",
      path: ws.path,
      base: baseFor(ctx, ws),
      file: q.file ?? null,
      ...(q.rev ? { rev: q.rev } : {}),
    });
  });

  app.get("/api/workspaces/:id/commits", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const q = parse(CommitsQuery, req.query, "query");
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, {
      type: "workspace.log",
      path: ws.path,
      base: baseFor(ctx, ws),
      limit: q.limit,
    });
  });

  app.get("/api/workspaces/:id/graph", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const q = parse(GraphQuery, req.query, "query");
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, {
      type: "workspace.graph",
      path: ws.path,
      base: baseFor(ctx, ws),
      scope: q.scope,
      limit: q.limit,
      ...(q.file ? { file: q.file } : {}),
    });
  });

  app.get("/api/workspaces/:id/paths", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, { type: "workspace.paths", path: ws.path });
  });

  app.get("/api/workspaces/:id/files", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const q = parse(FilesQuery, req.query, "query");
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, { type: "workspace.files", path: ws.path, dir: q.dir });
  });

  app.get("/api/workspaces/:id/file", async (req) => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const q = parse(FileQuery, req.query, "query");
    requireConnected(ctx, ws.hostId);
    return ctx.hostHub.request(ws.hostId, {
      type: "workspace.readFile",
      path: ws.path,
      file: q.path,
    });
  });

  // ---- Workspace tools (search, edit, named commands) --------------------------------------
  // The host does the work and holds the authority over its files; the coordinator says which
  // worktree is meant, from its own records, and passes the answer on without keeping it.

  /** The workspace a tool acts on: recorded, not removed, on a host connected now. */
  const toolWorkspace = (req: FastifyRequest): Workspace => {
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    if (ws.archivedAt) throw new PiFiError("not_found", "This worktree was removed");
    requireConnected(ctx, ws.hostId);
    return ws;
  };
  /**
   * Ask the host and check its answer. What comes back is private: it is not for a device or a
   * workspace that was withdrawn while the host worked.
   */
  const askHost = async <S extends z.ZodType>(
    req: FastifyRequest,
    ws: Workspace,
    schema: S,
    command: HostCommand,
    timeoutMs?: number,
  ): Promise<z.output<S>> => {
    const result = await ctx.hostHub.request(
      ws.hostId,
      command,
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    const device = ctx.store.devices.get(deviceOf(req).id);
    if (!device || device.revokedAt) throw new PiFiError("forbidden", "Device is no longer active");
    toolWorkspace(req);
    const parsed = schema.safeParse(result);
    if (!parsed.success) throw new PiFiError("internal", `Invalid ${command.type} response`);
    return parsed.data;
  };
  const noStore = (reply: FastifyReply) => reply.header("Cache-Control", "private, no-store");

  app.get("/api/workspaces/:id/tools", async (req, reply) => {
    noStore(reply);
    const ws = ctx.store.workspaces.require((req.params as { id: string }).id);
    const can = (feature: string) => !ws.archivedAt && ctx.hostHub.supports(ws.hostId, feature);
    return {
      search: can(WORKSPACE_SEARCH_FEATURE),
      edit: can(WORKSPACE_EDIT_FEATURE),
      actions: can(WORKSPACE_ACTIONS_FEATURE),
    } satisfies WorkspaceTools;
  });

  /** The worktree as recorded, for the host to check against what is on its disk. */
  const target = (ws: Workspace): WorktreeTarget => ({
    path: ws.path,
    checkoutPath: ctx.store.checkouts.require(ws.checkoutId).path,
    branch: ws.branch,
  });

  app.put("/api/workspaces/:id/file", async (req, reply) => {
    noStore(reply);
    requirePerson(req, "Edit files");
    const body = parse(WorkspaceWriteBody, req.body);
    const ws = toolWorkspace(req);
    return askHost(req, ws, WorkspaceWriteResult, {
      type: "workspace.writeFile",
      target: target(ws),
      ...body,
    });
  });

  // Named commands from the host's own quick-actions.json. The web app names one and confirms what
  // it was shown; it never sends a command, an argument or a path.
  const actionTarget = (ws: Workspace): WorkspaceActionTarget => ({
    ...target(ws),
    projectId: ctx.store.checkouts.require(ws.checkoutId).projectId,
    workspaceId: ws.id,
  });
  const RUN_ACTIONS = "Run quick actions";

  app.get("/api/workspaces/:id/actions", async (req, reply) => {
    noStore(reply);
    requirePerson(req, RUN_ACTIONS);
    const ws = toolWorkspace(req);
    return askHost(req, ws, WorkspaceActionsResult, {
      type: "workspace.actions",
      target: actionTarget(ws),
    });
  });
  app.post("/api/workspaces/:id/actions/start", async (req, reply) => {
    noStore(reply);
    requirePerson(req, RUN_ACTIONS);
    const body = parse(WorkspaceActionStartBody, req.body);
    const ws = toolWorkspace(req);
    return askHost(req, ws, WorkspaceActionStarted, {
      type: "workspace.actionStart",
      target: actionTarget(ws),
      ...body,
    });
  });
  app.get("/api/workspaces/:id/actions/status", async (req, reply) => {
    noStore(reply);
    requirePerson(req, RUN_ACTIONS);
    const { runId } = parse(WorkspaceActionRunBody, req.query, "query");
    const ws = toolWorkspace(req);
    return askHost(req, ws, WorkspaceActionRun, {
      type: "workspace.actionStatus",
      target: actionTarget(ws),
      runId,
    });
  });
  app.post("/api/workspaces/:id/actions/cancel", async (req, reply) => {
    noStore(reply);
    requirePerson(req, RUN_ACTIONS);
    const { runId } = parse(WorkspaceActionRunBody, req.body);
    const ws = toolWorkspace(req);
    return askHost(req, ws, WorkspaceActionRun, {
      type: "workspace.actionCancel",
      target: actionTarget(ws),
      runId,
    });
  });

  /** A POST so that what is searched for stays out of URLs and access logs. */
  app.post("/api/workspaces/:id/search", async (req, reply) => {
    noStore(reply);
    const body = parse(WorkspaceSearchBody, req.body);
    const ws = toolWorkspace(req);
    return askHost(
      req,
      ws,
      WorkspaceSearchResult,
      { type: "workspace.search", path: ws.path, ...body },
      10_000,
    );
  });
}
