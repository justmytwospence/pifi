import {
  type Interaction,
  newId,
  type Session,
  type TermCoordinatorMsg,
  type TerminalViewer,
  type TermServerToViewer,
  TermViewerToServer,
  terminalProgramStatus,
} from "@pifi/protocol";
import type { Logger } from "pino";
import type { WebSocket } from "ws";
import type { HostHub } from "./host-hub.js";
import type { Store } from "./store.js";

const WsOpen = 1;

interface Stream {
  socket: WebSocket;
  hostId: string;
  sessionId: string;
  /** The viewer asked for `status` frames (`?status=1`). */
  status: boolean;
  lastStatus: string | null;
}

/**
 * `/ws/terminal/:sessionId`: relays a viewer's terminal stream to the session's host (`term`
 * frames with a stream id) and the host's output back. Only hosts that announce the `terminal`
 * capability get these frames. Viewers that ask (`?status=1`) also get the session's state as an
 * OSC 7501 root record, built from PiFi's state (cards, approvals, what was seen elsewhere).
 */
export class TerminalHub {
  private readonly streams = new Map<string, Stream>();

  constructor(
    private readonly store: Store,
    private readonly hostHub: Pick<HostHub, "isConnected" | "sendTerm">,
    private readonly log: Logger,
  ) {
    store.hub.on("event", (ev) => {
      if (ev.type === "session.updated") this.sessionChanged((ev.data as Session).id);
      else if (ev.type === "interaction.updated")
        this.sessionChanged((ev.data as Interaction).sessionId);
    });
  }

  handleSocket(
    socket: WebSocket,
    sessionId: string,
    cols: number,
    rows: number,
    passive = false,
    status = false,
    viewer?: TerminalViewer,
  ): void {
    const refuse = (
      reason: string,
      code: NonNullable<Extract<TermServerToViewer, { t: "closed" }>["code"]>,
    ) => {
      this.sendTo(socket, { t: "closed", reason, code });
      socket.close(1000, "closed");
    };
    const session = this.store.sessions.get(sessionId);
    if (!session || session.archivedAt !== null) {
      refuse(session ? "Session is archived" : "Session not found", "session_unavailable");
      return;
    }
    const host = this.store.hosts.get(session.hostId);
    if (!host) {
      refuse("Session host not found", "session_unavailable");
      return;
    }
    if (host.revokedAt) {
      refuse(`Host ${host.name} was revoked`, "forbidden");
      return;
    }
    if (host.capabilities?.terminal !== true) {
      refuse("This session's host does not run terminal sessions", "unsupported");
      return;
    }
    if (!this.hostHub.isConnected(host.id)) {
      refuse(`Host ${host.name} is not connected`, "host_unreachable");
      return;
    }
    const streamId = newId("trm");
    const stream: Stream = { socket, hostId: host.id, sessionId, status, lastStatus: null };
    this.streams.set(streamId, stream);
    socket.on("message", (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const msg = TermViewerToServer.safeParse(json);
      if (msg.success) this.toHost(streamId, msg.data);
    });
    socket.on("close", () => {
      if (!this.streams.has(streamId)) return;
      this.streams.delete(streamId);
      this.toHost(streamId, { t: "close" }, host.id);
    });
    socket.on("error", (err) => this.log.debug({ err, streamId }, "terminal socket error"));
    if (
      !this.hostHub.sendTerm(host.id, streamId, {
        t: "open",
        sessionId,
        cols,
        rows,
        ...(passive ? { passive } : {}),
        ...(viewer ? { viewer } : {}),
      })
    ) {
      this.streams.delete(streamId);
      refuse(`Host ${host.name} is not connected`, "host_unreachable");
      return;
    }
    if (status) this.sendStatus(stream);
  }

  private sessionChanged(sessionId: string | null | undefined): void {
    if (!sessionId) return;
    for (const s of this.streams.values()) {
      if (s.status && s.sessionId === sessionId) this.sendStatus(s);
    }
  }

  private sendStatus(s: Stream): void {
    const session = this.store.sessions.get(s.sessionId);
    const question =
      this.store.interactions.list(
        "session_id = ? AND state = 'pending'",
        [s.sessionId],
        "created_at",
      )[0]?.title ?? null;
    const status = session ? terminalProgramStatus(session, question) : null;
    const key = JSON.stringify(status);
    if (key === s.lastStatus) return;
    s.lastStatus = key;
    this.sendTo(s.socket, { t: "status", status });
  }

  /** A `term` frame from a host. */
  frame(hostId: string, streamId: string, msg: TermServerToViewer): void {
    const s = this.streams.get(streamId);
    if (!s || s.hostId !== hostId) return;
    this.sendTo(s.socket, msg);
    if (msg.t === "closed") {
      this.streams.delete(streamId);
      s.socket.close(1000, "closed");
    }
  }

  /** A host's link dropped: end its streams. */
  disconnected(hostId: string): void {
    for (const [id, s] of this.streams) {
      if (s.hostId !== hostId) continue;
      this.streams.delete(id);
      this.sendTo(s.socket, { t: "closed", reason: "Host disconnected", code: "host_unreachable" });
      s.socket.close(1000, "closed");
    }
  }

  private toHost(streamId: string, msg: TermCoordinatorMsg, hostId?: string): void {
    const target = hostId ?? this.streams.get(streamId)?.hostId;
    if (target) this.hostHub.sendTerm(target, streamId, msg);
  }

  private sendTo(socket: WebSocket, msg: TermServerToViewer): void {
    if (socket.readyState === WsOpen) socket.send(JSON.stringify(msg));
  }
}
