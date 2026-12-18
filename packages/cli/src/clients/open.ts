import type { ClientToServer, OpenReportRow, OpenStatus } from "@pifi/protocol";
import type { PiFiClient } from "@pifi/terminal";

/*
 * Open in… on a client daemon's connection: registration, routing and answers. Where the views go
 * is the driver's business (`ClientDaemon.openOnce`).
 */

/** The coordinator API level that routes Open in… requests. */
export const OPEN_API_LEVEL = 26;

/** A request PiFi addressed to this client (`client.open.request`). */
export interface OpenOnceRequest {
  phase: "preview" | "open";
  requestId: string;
  clientId: string;
  sessionIds: string[];
  expiresAt: string;
}

/** The connection Open once is offered over (the daemon's `/ws/client`). */
export interface OpenChannel {
  /** The coordinator's acknowledged API level on the live connection; null before it is known. */
  apiLevel(): number | null;
  send(frame: ClientToServer): boolean;
  /** Validated `client.open.request` frames; returns an unsubscribe. */
  onOpenRequest(fn: (req: OpenOnceRequest) => void): () => void;
  /** Each time the connection becomes live (first sync and every reconnect). */
  onLive(fn: () => void): () => void;
  /** Each time the live connection drops. */
  onDisconnect(fn: () => void): () => void;
}

export interface OpenService {
  /** The client report succeeded: register on this connection if not yet. */
  reported(): void;
  stop(): void;
}

/**
 * Offer Open once on the daemon's connection: register after the client report succeeded and on
 * every later live connection (when the coordinator routes it), then answer addressed requests.
 * Drops misdirected, expired and unregistered requests; answers a repeated request id from its
 * result, never by opening again; aborts work in hand on disconnect or expiry.
 */
export function startOpenService(opts: {
  channel: OpenChannel;
  clientId: string;
  layout: string;
  handle: (
    phase: "preview" | "open",
    sessionIds: string[],
    signal: AbortSignal,
    deadline: number,
  ) => Promise<OpenReportRow[]>;
  log: (line: string) => void;
  now?: () => number;
}): OpenService {
  const { channel, clientId, log } = opts;
  const now = opts.now ?? Date.now;
  let reported = false;
  let registered = false;
  let stopped = false;
  let oldLogged = false;
  const results = new Map<string, { rows: OpenReportRow[] | null; expires: number }>();
  const inflight = new Set<AbortController>();

  const register = () => {
    if (stopped || !reported || registered) return;
    const level = channel.apiLevel();
    if (level === null) return;
    if (level < OPEN_API_LEVEL) {
      if (!oldLogged) log("this coordinator does not offer Open once yet");
      oldLogged = true;
      return;
    }
    const sent = channel.send({
      type: "client.open.register",
      clientId,
      version: 1,
      layout: opts.layout,
    });
    if (sent !== false) {
      registered = true;
      log(`offered Open once as ${clientId}`);
    }
  };

  const send = (req: OpenOnceRequest, rows: OpenReportRow[]) => {
    if (stopped || !registered) return;
    channel.send({
      type: "client.open.result",
      requestId: req.requestId,
      clientId,
      phase: req.phase,
      rows,
    });
  };

  const onRequest = (req: OpenOnceRequest) => {
    if (stopped || !registered || req.clientId !== clientId) return;
    const expires = Date.parse(req.expiresAt);
    const t = now();
    for (const [k, v] of results) if (v.expires <= t) results.delete(k);
    if (!Number.isFinite(expires) || expires <= t) return;
    const key = `${req.phase}:${req.requestId}`;
    const known = results.get(key);
    if (known) {
      // The same request again: answer from its result, never open twice.
      if (known.rows) send(req, known.rows);
      return;
    }
    results.set(key, { rows: null, expires });
    const ids = [...new Set(req.sessionIds)].slice(0, 100);
    const ctl = new AbortController();
    inflight.add(ctl);
    const timer = setTimeout(() => ctl.abort("expired"), Math.max(0, expires - t));
    timer.unref?.();
    void opts
      .handle(req.phase, ids, ctl.signal, expires)
      .then((rows) => {
        results.set(key, { rows, expires });
        if (!ctl.signal.aborted || ctl.signal.reason === "expired") send(req, rows);
      })
      .catch((err) => {
        log(`open request failed: ${(err as Error).message}`);
        const rows = ids.map((sessionId) => ({
          sessionId,
          status: (req.phase === "open" ? "failed" : "unavailable") as OpenStatus,
          reason: "This client could not answer",
        }));
        results.set(key, { rows, expires });
        send(req, rows);
      })
      .finally(() => {
        clearTimeout(timer);
        inflight.delete(ctl);
      });
  };

  const offs = [
    channel.onOpenRequest(onRequest),
    channel.onLive(() => {
      registered = false;
      register();
    }),
    channel.onDisconnect(() => {
      registered = false;
      for (const c of inflight) c.abort("disconnected");
    }),
  ];
  register();
  return {
    reported() {
      reported = true;
      register();
    },
    stop() {
      stopped = true;
      for (const off of offs) off();
      for (const c of inflight) c.abort("disconnected");
    },
  };
}

/** The daemon's live connection as Open once's channel. */
export function openChannel(client: PiFiClient): OpenChannel {
  return {
    apiLevel: () => client.apiLevel,
    send: (frame) => {
      if (frame.type === "client.open.register") {
        return client.registerOpen(frame.clientId, frame.layout);
      }
      if (frame.type === "client.open.result") {
        const { type: _type, ...result } = frame;
        return client.sendOpenResult(result);
      }
      return client.send(frame);
    },
    onOpenRequest: (fn) => client.onOpenRequest(fn),
    onLive: (fn) => client.onLive(fn),
    onDisconnect: (fn) => {
      let live = client.store.getState().connection.state === "live";
      return client.store.subscribe(() => {
        const now = client.store.getState().connection.state === "live";
        if (live && !now) fn();
        live = now;
      });
    },
  };
}
