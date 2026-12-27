import {
  AdapterActionRequest,
  BranchRequest,
  CacheAlertRequest,
  CommandView,
  CompactRequest,
  CompleteRequest,
  CreateSessionRequest,
  DevicePrompt,
  HostBranchResult,
  HostNavigateResult,
  ImportableSession,
  ImportSessionRequest,
  McpActionRequest,
  McpSignIn,
  McpSignInFinishRequest,
  McpSignInStartRequest,
  ModelStateResult,
  NavigateRequest,
  NavigateResult,
  newId,
  PiFiError,
  PromptRequest,
  RenameRequest,
  type Session,
  SessionAdaptersResult,
  SessionCommandsResult,
  SessionCompleteResult,
  SessionExportResult,
  SessionMcpDetail,
  SessionModelsResult,
  SessionTreeResult,
  SetModelRequest,
  SetPrimaryRequest,
  SetThinkingRequest,
  TranscriptItem,
} from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sha256 } from "../auth.js";
import type { CoordinatorContext } from "../context.js";
import { deviceOf, parse, requirePerson } from "../http.js";
import { requireService } from "../services.js";
import {
  archiveSession,
  resumeSession,
  returnToAutomation,
  stopSession,
  takeover,
} from "../sessions/control.js";
import {
  createSession,
  LIVE_RUNTIMES,
  pinIfOutsideScope,
  requireConnected,
  resetTranscript,
  resolveProfile,
} from "../sessions/service.js";
import { refreshSubagentTranscript, SUBAGENT_READ_ONLY } from "../sessions/subagents.js";
import { requireWorkProject } from "../work-projects.js";

function requireLiveSession(ctx: CoordinatorContext, s: Session): void {
  if (s.readOnly) throw new PiFiError("forbidden", SUBAGENT_READ_ONLY);
  if (!LIVE_RUNTIMES.includes(s.runtime) || s.runtime === "starting") {
    throw new PiFiError(
      "conflict",
      s.runtime === "starting"
        ? "Session is still starting"
        : `Session ${s.runtime}: Resume to send`,
    );
  }
  requireConnected(ctx, s.hostId);
}

function requireSessionControls(ctx: CoordinatorContext, s: Session): void {
  requireLiveSession(ctx, s);
  if (ctx.store.hosts.get(s.hostId)?.capabilities?.sessionControls !== true) {
    throw new PiFiError(
      "invalid_request",
      "Update PiFi on this host to change the model, effort or commands from here",
    );
  }
}

function requireWritableSession(s: Session): void {
  if (s.readOnly) throw new PiFiError("forbidden", SUBAGENT_READ_ONLY);
  if (s.archivedAt) throw new PiFiError("conflict", "Session is archived");
}

function requireAdapterDevelopment(ctx: CoordinatorContext, s: Session): void {
  requireConnected(ctx, s.hostId);
  if (ctx.store.hosts.get(s.hostId)?.capabilities?.adapterDevelopment !== true) {
    throw new PiFiError(
      "unsupported_capability",
      "Update PiFi on this host to inspect or reload adapters",
    );
  }
}

const ListQuery = z.object({
  projectId: z.string().optional(),
  hostId: z.string().optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
  archived: z.enum(["only"]).optional(),
  topLevel: z.enum(["true"]).optional(),
  q: z.string().max(200).optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
const TranscriptQuery = z.object({
  before: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  afterRev: z.coerce.number().int().min(0).optional(),
  epoch: z.coerce.number().int().min(0).optional(),
});
const InboxQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const AbortRequest = z.object({ clearQueue: z.boolean().default(false) });
const ImportableQuery = z.object({ hostId: z.string() });
const McpSignInQuery = z.object({ server: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const McpFlowParams = z.object({ flowId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const DevicePromptQuery = z.object({ revision: z.coerce.number().int().min(1) });

function normalizeImportable(raw: unknown): ImportableSession[] {
  const list = Array.isArray(raw) ? raw : ((raw as { sessions?: unknown })?.sessions ?? []);
  return ImportableSession.array().parse(list);
}

export function registerSessionRoutes(app: FastifyInstance, ctx: CoordinatorContext): void {
  const get = (id: string) => ctx.store.sessions.require(id);
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get("/api/sessions", async (req) => {
    const q = parse(ListQuery, req.query, "query");
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (q.projectId) {
      where.push("project_id = ?");
      params.push(q.projectId);
    }
    if (q.hostId) {
      where.push("host_id = ?");
      params.push(q.hostId);
    }
    if (q.archived === "only") where.push("archived_at IS NOT NULL");
    else if (q.includeArchived !== "true") where.push("archived_at IS NULL");
    if (q.topLevel) where.push("COALESCE(json_extract(json, '$.provenance'), '') != 'subagent'");
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, "\\$&")}%`;
      where.push(
        "(json_extract(json, '$.title') LIKE ? ESCAPE '\\' OR json_extract(json, '$.cwd') LIKE ? ESCAPE '\\')",
      );
      params.push(like, like);
    }
    if (q.before) {
      where.push("last_activity_at < ?");
      params.push(q.before);
    }
    if (q.limit) params.push(q.limit);
    return ctx.store.sessions.list(
      where.join(" AND ") || undefined,
      params,
      q.limit ? "last_activity_at DESC LIMIT ?" : "last_activity_at DESC",
    );
  });

  /** Store a native Pi session file as a stopped, imported PiFi session. */
  function importNative(
    native: {
      sessionId: string;
      sessionFile: string;
      cwd: string;
      name: string | null;
      mtime: string;
    },
    hostId: string,
    projectIdIn: string | null,
    items: Record<string, unknown>[],
  ): Session {
    const ws = ctx.store.workspaceByPath(hostId, native.cwd);
    const projectId = projectIdIn ?? ws?.projectId ?? null;
    if (ws && projectId !== ws.projectId) {
      throw new PiFiError("invalid_request", "The native session belongs to another project");
    }
    const project = projectId ? ctx.store.projects.require(projectId) : null;
    const host = ctx.store.hosts.require(hostId);
    const now = ctx.store.nowIso();
    const id = newId("ses");
    const session: Session = {
      id,
      title: native.name ?? native.cwd.split("/").pop() ?? "Imported session",
      subtitle: null,
      hostId,
      workspaceId: ws && ws.projectId === projectId ? ws.id : null,
      projectId,
      cwd: native.cwd,
      nativeHandle: { sessionId: native.sessionId, sessionFile: native.sessionFile },
      profileSnapshot: resolveProfile(ctx, null, project),
      runtime: "stopped",
      runtimeDetail: null,
      connectivity: host.connectivity,
      runId: null,
      taskId: null,
      provenance: "imported",
      readOnly: false,
      lastActivityAt: native.mtime,
      archivedAt: null,
      queue: { steering: [], followUp: [] },
      stats: null,
      lastAssistantText: null,
      createdAt: now,
    };
    ctx.store.tx(() => {
      const dup = ctx.store.sessionByNativeFile(hostId, native.sessionFile);
      if (dup) {
        throw new PiFiError("conflict", "This Pi session was already imported", {
          sessionId: dup.id,
        });
      }
      ctx.store.putSession(session);
      items.forEach((raw, i) => {
        const item = TranscriptItem.safeParse({
          ...raw,
          id: raw.id ?? newId("itm"),
          order: typeof raw.order === "number" ? raw.order : i,
          at: raw.at ?? native.mtime,
          sessionId: id,
        });
        if (item.success) ctx.store.upsertItem(item.data);
      });
    });
    return session;
  }

  /** Inactive native Pi sessions on a host, marked when already imported. */
  app.get("/api/sessions/importable", async (req) => {
    const q = parse(ImportableQuery, req.query, "query");
    requireConnected(ctx, q.hostId);
    const list = normalizeImportable(
      await ctx.hostHub.request(q.hostId, { type: "session.importable" }),
    );
    return list.map((s) => ({
      ...s,
      importedSessionId: ctx.store.sessionByNativeFile(q.hostId, s.sessionFile)?.id ?? null,
    }));
  });

  /** Import an inactive native session: stopped, provenance imported, transcript from Pi. */
  app.post("/api/sessions/import", async (req, reply) => {
    const body = parse(ImportSessionRequest, req.body);
    requireConnected(ctx, body.hostId);
    const already = ctx.store.sessionByNativeFile(body.hostId, body.sessionFile);
    if (already) {
      throw new PiFiError("conflict", "This Pi session was already imported", {
        sessionId: already.id,
      });
    }
    const list = normalizeImportable(
      await ctx.hostHub.request(body.hostId, { type: "session.importable" }),
    );
    const native = list.find((s) => s.sessionFile === body.sessionFile);
    if (!native) throw new PiFiError("not_found", "Pi session file not found on host");
    if (!native.inactive) {
      throw new PiFiError(
        "conflict",
        "This Pi session is still active; close it in Pi before importing",
      );
    }
    const rawItems = await ctx.hostHub.request<unknown>(body.hostId, {
      type: "session.readNative",
      sessionFile: body.sessionFile,
    });
    const items = (
      Array.isArray(rawItems) ? rawItems : ((rawItems as { items?: unknown })?.items ?? [])
    ) as Record<string, unknown>[];
    const session = importNative(native, body.hostId, body.projectId ?? null, items);
    return reply.code(201).send(session);
  });

  app.get("/api/sessions/:id", async (req) => get(idOf(req)));

  // Device-authenticated owner inspection, not an agent tool invocation or read acknowledgement.
  app.get("/api/sessions/:id/inbox", async (req) => {
    const session = get(idOf(req));
    const query = parse(InboxQuery, req.query, "query");
    return requireService(ctx, "messages").readInbox(session.id, query, { markRead: false });
  });

  app.post("/api/sessions", async (req, reply) => {
    const body = parse(CreateSessionRequest, req.body);
    // The first record is synchronous, in the transaction which creates the session. A lost
    // HTTP reply can be retried without a second session, even while its worktree is starting.
    type Receipt = { requestId: string; fingerprint: string; sessionId: string };
    const key = `sessionLaunches:${deviceOf(req).id}`;
    const { requestId } = body;
    const receipts = requestId ? ctx.store.getSetting<Receipt[]>(key, []) : [];
    const prior = receipts.find((r) => r.requestId === requestId);
    const fingerprint = requestId ? sha256(JSON.stringify(body)) : "";
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new PiFiError("conflict", "This launch request belongs to a different session.");
      return reply.code(202).send(ctx.store.sessions.require(prior.sessionId));
    }
    const scopeId = body.scopeId ?? body.viewId;
    const scope = scopeId ? ctx.store.scopes.require(scopeId) : null;
    let recorded = false;
    const { session } = createSession(ctx, body, (saved) => {
      // createSession records the worktree again asynchronously. Do not rewind newer receipts.
      if (!requestId || recorded) return;
      recorded = true;
      ctx.store.setSetting(key, [
        ...receipts.slice(-127),
        { requestId, fingerprint, sessionId: saved.id },
      ]);
    });
    if (scope) pinIfOutsideScope(ctx, scope.id, session.id);
    return reply.code(202).send(session);
  });

  app.get("/api/sessions/:id/transcript", async (req) => {
    const s = get(idOf(req));
    const q = parse(TranscriptQuery, req.query, "query");
    // A subagent view is read from its native file: opening it (the first page) shows progress.
    if (q.before === undefined) await refreshSubagentTranscript(ctx, s);
    const epoch = s.transcriptEpoch ?? 0;
    const rev = ctx.store.maxItemRev(s.id);
    if (q.afterRev !== undefined && q.before === undefined) {
      if (q.epoch === epoch) {
        const d = ctx.store.listItemsAfterRev(s.id, q.afterRev, 1000);
        if (!d.more) return { items: d.items, hasMore: false, epoch, rev, delta: true };
      }
      return { ...ctx.store.listItems(s.id, { limit: q.limit }), epoch, rev, reset: true };
    }
    return { ...ctx.store.listItems(s.id, { before: q.before, limit: q.limit }), epoch, rev };
  });

  /** Current partial stream and pending interactions, from the host. */
  app.get("/api/sessions/:id/snapshot", async (req) => {
    const s = get(idOf(req));
    requireConnected(ctx, s.hostId);
    return ctx.hostHub.request(s.hostId, { type: "session.snapshot", sessionId: s.id });
  });

  app.post("/api/sessions/:id/prompt", async (req) => {
    let s = get(idOf(req));
    const body = parse(PromptRequest, req.body);
    // Sending to an archived session brings it back, as resuming it in a terminal does.
    if (s.archivedAt && !s.readOnly)
      s = ctx.store.tx(() => ctx.store.putSession({ ...get(s.id), archivedAt: null }));
    // A stopped session resumes on its own when you send to it.
    if (
      !s.readOnly &&
      s.nativeHandle &&
      !LIVE_RUNTIMES.includes(s.runtime) &&
      body.mode === "prompt"
    ) {
      await resumeSession(ctx, s);
      s = get(s.id);
      requireConnected(ctx, s.hostId);
    } else {
      requireLiveSession(ctx, s);
    }
    const run = ctx.store.runForSession(s);
    const result = await ctx.hostHub.request(s.hostId, {
      type: "session.prompt",
      sessionId: s.id,
      text: body.text,
      images: body.images,
      mode: body.mode,
      origin: "human",
      controlRevision: run?.controlRevision ?? 1,
    });
    const view = (result as { view?: unknown } | null)?.view;
    if (view) CommandView.parse(view);
    return {
      ok: true,
      clientMessageId: body.clientMessageId ?? null,
      result: result ?? null,
      automationActive: run?.controlMode === "automation",
    };
  });

  app.get("/api/sessions/:id/models", async (req) => {
    const s = get(idOf(req));
    requireSessionControls(ctx, s);
    return SessionModelsResult.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.models", sessionId: s.id }),
    );
  });

  app.get("/api/sessions/:id/commands", async (req) => {
    const s = get(idOf(req));
    requireSessionControls(ctx, s);
    return SessionCommandsResult.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.commands", sessionId: s.id }),
    );
  });

  app.post("/api/sessions/:id/complete", async (req) => {
    const s = get(idOf(req));
    const body = parse(CompleteRequest, req.body);
    requireSessionControls(ctx, s);
    return SessionCompleteResult.parse(
      await ctx.hostHub.request(s.hostId, {
        type: "session.complete",
        sessionId: s.id,
        text: body.text,
      }),
    );
  });

  app.get("/api/sessions/:id/tree", async (req) => {
    const s = get(idOf(req));
    requireSessionControls(ctx, s);
    return SessionTreeResult.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.tree", sessionId: s.id }),
    );
  });

  app.get("/api/sessions/:id/mcp", async (req) => {
    const s = get(idOf(req));
    requireConnected(ctx, s.hostId);
    return SessionMcpDetail.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.mcp", sessionId: s.id }),
    );
  });

  app.post("/api/sessions/:id/mcp/action", async (req) => {
    const s = get(idOf(req));
    const body = parse(McpActionRequest, req.body);
    requireWritableSession(s);
    requireConnected(ctx, s.hostId);
    const result = await ctx.hostHub.request(s.hostId, {
      type: "session.mcpAction",
      sessionId: s.id,
      server: body.server,
      verb: body.verb,
    });
    return { ok: true, result: result ?? null };
  });

  /** Sign in to a built-in MCP server through a helper Pi on the host (`mcpSignIn.v1`). */
  const mcpSignIn = async (
    req: { params: unknown },
    op: "start" | "status" | "complete" | "cancel",
    server: string,
    extra: { flowId?: string; redirectUrl?: string } = {},
    timeoutMs?: number,
  ) => {
    const s = get(idOf(req));
    requireWritableSession(s);
    requireConnected(ctx, s.hostId);
    const result = await ctx.hostHub.request(
      s.hostId,
      { type: "session.mcpSignIn", sessionId: s.id, server, op, ...extra },
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    return McpSignIn.parse(result);
  };
  app.post("/api/sessions/:id/mcp/signin", async (req) => {
    const body = parse(McpSignInStartRequest, req.body);
    return mcpSignIn(req, "start", body.server, {}, 45_000);
  });
  app.get("/api/sessions/:id/mcp/signin/:flowId", async (req) => {
    const q = parse(McpSignInQuery, req.query, "query");
    const { flowId } = parse(McpFlowParams, req.params, "params");
    return mcpSignIn(req, "status", q.server, { flowId });
  });
  app.post("/api/sessions/:id/mcp/signin/:flowId", async (req) => {
    const q = parse(McpSignInQuery, req.query, "query");
    const { flowId } = parse(McpFlowParams, req.params, "params");
    const body = parse(McpSignInFinishRequest, req.body);
    return mcpSignIn(req, "complete", q.server, { flowId, redirectUrl: body.redirectUrl }, 45_000);
  });
  app.delete("/api/sessions/:id/mcp/signin/:flowId", async (req) => {
    const q = parse(McpSignInQuery, req.query, "query");
    const { flowId } = parse(McpFlowParams, req.params, "params");
    return mcpSignIn(req, "cancel", q.server, { flowId });
  });

  /**
   * The private code of a pending device sign-in, read from the host each time and kept nowhere:
   * not stored, cached, logged or pushed. Null while the plugin has none to show.
   */
  app.get("/api/sessions/:id/interactions/:interactionId/device-prompt", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    requirePerson(req, "Sign in");
    const { interactionId } = req.params as { interactionId: string };
    const { revision } = parse(DevicePromptQuery, req.query, "query");
    // Checked before the read and again after it: the dialog may be settled meanwhile.
    const check = () => {
      const s = get(idOf(req));
      const interaction = ctx.store.interactions.get(interactionId);
      if (!interaction || interaction.sessionId !== s.id) {
        throw new PiFiError("not_found", "Sign-in request not found");
      }
      requireWritableSession(s);
      if (
        interaction.revision !== revision ||
        interaction.state !== "pending" ||
        !interaction.devicePrompt
      ) {
        throw new PiFiError("conflict", "This sign-in request is no longer waiting");
      }
      requireConnected(ctx, s.hostId);
      if (!ctx.hostHub.supportsDevicePrompt(s.hostId)) {
        throw new PiFiError(
          "unsupported_capability",
          "Update PiFi on this host to sign in from here",
        );
      }
      return s;
    };
    const s = check();
    const raw = await ctx.hostHub.request(
      s.hostId,
      { type: "session.devicePrompt", sessionId: s.id, interactionId, revision },
      { timeoutMs: 10_000 },
    );
    check();
    const prompt = DevicePrompt.nullable().safeParse(raw);
    // Not the parse error: it would quote the code.
    if (!prompt.success) throw new PiFiError("internal", "Invalid sign-in details from the host");
    const live = prompt.data && Date.parse(prompt.data.expiresAt) > ctx.store.now().getTime();
    return reply.send(live ? prompt.data : null);
  });

  app.post("/api/sessions/:id/branch", async (req, reply) => {
    const s = get(idOf(req));
    const body = parse(BranchRequest, req.body);
    requireSessionControls(ctx, s);
    const checkProject = () => {
      if (s.projectId) requireWorkProject(ctx, s.projectId);
    };
    checkProject();
    const r = HostBranchResult.parse(
      await ctx.hostHub.request(
        s.hostId,
        { type: "session.branch", sessionId: s.id, entryId: body.entryId, fork: body.fork },
        { beforeSend: checkProject },
      ),
    );
    if (!r.sessionFile) return { session: null, prefill: r.prefill };
    const native = await ctx.hostHub.request<{
      sessionId: string;
      cwd: string;
      name: string | null;
      items: Record<string, unknown>[];
    }>(s.hostId, { type: "session.readNative", sessionFile: r.sessionFile });
    const base = native.name ?? s.title;
    const session = importNative(
      {
        sessionId: native.sessionId,
        sessionFile: r.sessionFile,
        cwd: native.cwd,
        // /fork and /tree branch from an entry; /clone copies the session where it is.
        name: body.fork || body.entryId ? `Fork of ${base}` : `Copy of ${base}`,
        mtime: ctx.store.nowIso(),
      },
      s.hostId,
      s.projectId,
      native.items ?? [],
    );
    return reply.code(201).send({ session, prefill: r.prefill });
  });

  app.post("/api/sessions/:id/navigate", async (req) => {
    const s = get(idOf(req));
    const body = parse(NavigateRequest, req.body);
    requireWritableSession(s);
    requireSessionControls(ctx, s);
    if (
      s.terminal !== true ||
      ctx.store.hosts.get(s.hostId)?.capabilities?.treeNavigation !== true
    ) {
      throw new PiFiError("invalid_request", "Rewind needs a terminal session on an updated host");
    }
    if (s.runtime !== "idle") {
      throw new PiFiError("conflict", "Wait for the reply to finish before rewinding");
    }
    if (s.compacting) throw new PiFiError("conflict", "Wait for compaction to finish");
    const r = HostNavigateResult.parse(
      await ctx.hostHub.request(
        s.hostId,
        {
          type: "session.navigate",
          sessionId: s.id,
          entryId: body.entryId,
          summarize: body.summarize,
          instructions: body.instructions,
        },
        { timeoutMs: body.summarize ? 10 * 60_000 : 30_000 },
      ),
    );
    const epoch = resetTranscript(ctx, s.id, r.items);
    return NavigateResult.parse({ prefill: r.prefill, epoch });
  });

  app.post("/api/sessions/:id/reload", async (req) => {
    const s = get(idOf(req));
    requireSessionControls(ctx, s);
    await ctx.hostHub.request(
      s.hostId,
      { type: "session.reload", sessionId: s.id },
      { timeoutMs: 45_000 },
    );
    return { ok: true };
  });

  app.get("/api/sessions/:id/adapters", async (req) => {
    const s = get(idOf(req));
    requireAdapterDevelopment(ctx, s);
    return SessionAdaptersResult.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.adapters", sessionId: s.id }),
    );
  });

  app.post("/api/sessions/:id/adapters/reload", async (req) => {
    const s = get(idOf(req));
    requireWritableSession(s);
    requireAdapterDevelopment(ctx, s);
    const result = z
      .object({ generation: z.string().uuid() })
      .parse(
        await ctx.hostHub.request(s.hostId, { type: "session.reloadAdapters", sessionId: s.id }),
      );
    return { ok: true, generation: result.generation };
  });

  app.get("/api/sessions/:id/export", async (req) => {
    const s = get(idOf(req));
    requireSessionControls(ctx, s);
    return SessionExportResult.parse(
      await ctx.hostHub.request(s.hostId, { type: "session.export", sessionId: s.id }),
    );
  });

  app.post("/api/sessions/:id/model", async (req) => {
    const s = get(idOf(req));
    const body = parse(SetModelRequest, req.body);
    requireSessionControls(ctx, s);
    return ModelStateResult.parse(
      await ctx.hostHub.request(s.hostId, {
        type: "session.setModel",
        sessionId: s.id,
        provider: body.provider,
        modelId: body.modelId,
      }),
    );
  });

  app.post("/api/sessions/:id/thinking", async (req) => {
    const s = get(idOf(req));
    const body = parse(SetThinkingRequest, req.body);
    requireSessionControls(ctx, s);
    return ModelStateResult.parse(
      await ctx.hostHub.request(s.hostId, {
        type: "session.setThinking",
        sessionId: s.id,
        level: body.level,
      }),
    );
  });

  app.post("/api/sessions/:id/compact", async (req) => {
    const s = get(idOf(req));
    const body = parse(CompactRequest, req.body ?? {});
    requireSessionControls(ctx, s);
    if (s.runtime !== "idle") {
      throw new PiFiError("conflict", "Wait for the run to finish before compacting");
    }
    if (s.compacting) throw new PiFiError("conflict", "Compaction is already running");
    await ctx.hostHub.request(s.hostId, {
      type: "session.compact",
      sessionId: s.id,
      instructions: body.instructions?.trim() || null,
    });
    return { ok: true };
  });

  /** Edit queue: empty Pi's queue without stopping the run and return what was waiting. */
  app.post("/api/sessions/:id/queue/clear", async (req) => {
    const s = get(idOf(req));
    requireWritableSession(s);
    requireConnected(ctx, s.hostId);
    const result = (await ctx.hostHub.request(s.hostId, {
      type: "session.clearQueue",
      sessionId: s.id,
    })) as { cleared?: { steering?: unknown; followUp?: unknown } | null } | null;
    const texts = (v: unknown) =>
      Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
    return {
      steering: texts(result?.cleared?.steering),
      followUp: texts(result?.cleared?.followUp),
    };
  });

  app.post("/api/sessions/:id/abort", async (req) => {
    const s = get(idOf(req));
    const body = parse(AbortRequest, req.body);
    requireConnected(ctx, s.hostId);
    await ctx.hostHub.request(s.hostId, {
      type: "session.abort",
      sessionId: s.id,
      clearQueue: body.clearQueue,
    });
    return { ok: true };
  });

  app.post("/api/sessions/:id/stop", async (req) => {
    const s = get(idOf(req));
    requireConnected(ctx, s.hostId);
    return stopSession(ctx, s.id);
  });

  app.post("/api/sessions/:id/takeover", async (req) => takeover(ctx, idOf(req)));
  app.post("/api/sessions/:id/return-to-automation", async (req) => {
    const s = get(idOf(req));
    if (s.projectId) requireWorkProject(ctx, s.projectId);
    return returnToAutomation(ctx, s.id);
  });

  app.post("/api/sessions/:id/resume", async (req) => {
    const s = get(idOf(req));
    await resumeSession(ctx, s);
    return get(s.id);
  });

  /** Quit Pi and resume it, so it loads this host's PiFi (the fix for an outdated Pi). */
  app.post("/api/sessions/:id/restart", async (req) => {
    const s = get(idOf(req));
    requireWritableSession(s);
    requireConnected(ctx, s.hostId);
    // One started with `pifi run` restarts as it was launched (the host keeps its arguments,
    // directory and environment).
    if (!s.nativeHandle) {
      throw new PiFiError(
        "native_session_missing",
        "This session has no native Pi session to resume",
      );
    }
    if (s.runtime === "running" || s.runtime === "waiting_input")
      throw new PiFiError("conflict", "Wait for the run to finish before restarting Pi");
    if (LIVE_RUNTIMES.includes(s.runtime)) {
      await ctx.hostHub.request(s.hostId, { type: "session.stop", sessionId: s.id });
    }
    const stopped = get(s.id);
    if (LIVE_RUNTIMES.includes(stopped.runtime))
      throw new PiFiError("conflict", "Pi did not stop; try again");
    await resumeSession(ctx, stopped);
    return get(s.id);
  });

  app.post("/api/sessions/:id/cache-alert", async (req) => {
    const s = get(idOf(req));
    const body = parse(CacheAlertRequest, req.body);
    return ctx.store.tx(() => {
      const cur = ctx.store.sessions.require(s.id);
      if (!body.enabled) ctx.attention.resolve({ sessionId: s.id, reason: "cache_expiring" });
      return ctx.store.putSession({
        ...cur,
        cacheAlert: body.enabled
          ? { ttlSec: body.ttlSec, warnedFor: cur.cacheAlert?.warnedFor ?? null }
          : null,
      });
    });
  });

  app.post("/api/sessions/:id/rename", async (req) => {
    const s = get(idOf(req));
    const body = parse(RenameRequest, req.body);
    if (LIVE_RUNTIMES.includes(s.runtime) && s.runtime !== "starting") {
      requireConnected(ctx, s.hostId);
      await ctx.hostHub.request(s.hostId, {
        type: "session.rename",
        sessionId: s.id,
        title: body.title,
      });
    }
    return ctx.store.tx(() => {
      const cur = ctx.store.sessions.require(s.id);
      return ctx.store.putSession({ ...cur, title: body.title });
    });
  });

  /**
   * Archive. Stops an idle Pi process first; refuses while running, and refuses while the host is
   * offline if its Pi process may still be live (nothing could stop it or confirm it is gone).
   */
  app.post("/api/sessions/:id/archive", async (req) => archiveSession(ctx, idOf(req)));

  app.post("/api/sessions/:id/primary", async (req) => {
    const body = parse(SetPrimaryRequest, req.body);
    return ctx.store.tx(() => {
      const cur = get(idOf(req));
      if (cur.provenance === "subagent")
        throw new PiFiError("invalid_request", "Subagent sessions cannot be primary");
      if (cur.archivedAt) throw new PiFiError("conflict", "Unarchive the session first");
      if (body.primary) {
        const peers = cur.workspaceId
          ? ctx.store.sessions.list("workspace_id = ? AND archived_at IS NULL", [cur.workspaceId])
          : ctx.store.sessions
              .list("host_id = ? AND archived_at IS NULL", [cur.hostId])
              .filter((s) => s.workspaceId === null && s.cwd === cur.cwd);
        for (const s of peers) {
          if (s.id !== cur.id && s.primary) ctx.store.putSession({ ...s, primary: false });
        }
      }
      if ((cur.primary ?? false) === body.primary) return cur;
      return ctx.store.putSession({ ...cur, primary: body.primary });
    });
  });

  app.post("/api/sessions/:id/unarchive", async (req) =>
    ctx.store.tx(() => {
      const cur = get(idOf(req));
      return ctx.store.putSession({ ...cur, archivedAt: null });
    }),
  );

  /** Adapter action passthrough (panel/card buttons). */
  app.post("/api/sessions/:id/adapter-action", async (req) => {
    const s = get(idOf(req));
    const body = parse(AdapterActionRequest, req.body);
    requireWritableSession(s);
    requireConnected(ctx, s.hostId);
    const result = await ctx.hostHub.request(s.hostId, {
      type: "session.adapterAction",
      sessionId: s.id,
      ...(body.generation !== undefined ? { generation: body.generation } : {}),
      adapterId: body.adapterId,
      actionId: body.actionId,
      payload: body.payload ?? null,
    });
    return { ok: true, result: result ?? null };
  });

  /** A log an active adapter's panel shows (`adapter.ui.v3` log node). */
  app.get("/api/sessions/:id/adapter-log", async (req) => {
    const s = get(idOf(req));
    const q = parse(
      z.object({ adapterId: z.string().min(1).max(200), path: z.string().min(1).max(4096) }),
      req.query,
    );
    requireConnected(ctx, s.hostId);
    return ctx.hostHub.request(s.hostId, {
      type: "session.adapterLog",
      sessionId: s.id,
      adapterId: q.adapterId,
      path: q.path,
    });
  });
}
