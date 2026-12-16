import {
  CLIENT_CAPABILITIES,
  type ClientCapability,
  ClientToServer,
  type EventEnvelope,
  MIN_WEB_API_LEVEL,
  type ServerToClient,
  type StreamDelta,
  WEB_API_LEVEL,
} from "@pifi/protocol";
import type { Logger } from "pino";
import type { WebSocket } from "ws";
import type { AuthedDevice } from "./auth.js";
import { ClientOpenBroker } from "./client-open.js";
import { projectClientMessage, projectionIdFor } from "./client-projection.js";
import type { EventHub } from "./event-hub.js";
import type { PresenceService } from "./presence.js";
import type { Store } from "./store.js";

export interface ClientHubOptions {
  presence: PresenceService;
  /** Cursors further behind than this get a snapshot instead of a replay. */
  maxReplay?: number;
  pingIntervalMs?: number;
}

interface ClientConn {
  socket: WebSocket;
  deviceId: string;
  synced: boolean;
  alive: boolean;
  capabilities: Set<ClientCapability>;
  advertisesCapabilities: boolean;
}

const WsOpen = 1;
const MAX_BUFFERED = 8 * 1024 * 1024;

/**
 * `/ws/client`: cursor replay or snapshot on hello, then live durable events and stream deltas.
 * Presence messages are stored with an expiring foreground lease.
 */
export class ClientHub {
  private conns = new Set<ClientConn>();
  private pingTimer: NodeJS.Timeout | null = null;
  /** Open once: per-socket registrations, previews and receipts (see client-open.ts). */
  readonly open: ClientOpenBroker<ClientConn>;
  private readonly onEvent = (e: EventEnvelope) => {
    this.broadcast({ type: "event", event: e });
    if (e.type === "client.updated" || e.type === "client.deleted") {
      this.open.clientChanged((e.data as { id: string }).id);
    }
  };
  private readonly onStream = (delta: StreamDelta) => this.broadcast({ type: "stream", delta });
  private readonly onRevoked = ({ deviceId }: { deviceId: string }) =>
    this.forceLogout(deviceId, "This device was revoked");

  constructor(
    private readonly store: Store,
    private readonly hub: EventHub,
    private readonly log: Logger,
    private readonly opts: ClientHubOptions,
  ) {
    this.open = new ClientOpenBroker<ClientConn>(
      store,
      (conn, msg) => {
        if (!this.conns.has(conn) || conn.socket.readyState !== WsOpen) return false;
        this.sendTo(conn, msg);
        return conn.socket.readyState === WsOpen;
      },
      (deviceId) => [...this.conns].some((c) => c.deviceId === deviceId && c.synced),
      log,
    );
  }

  start(): void {
    this.hub.on("event", this.onEvent);
    this.hub.on("stream", this.onStream);
    this.hub.on("device.revoked", this.onRevoked);
    this.pingTimer = setInterval(() => this.heartbeat(), this.opts.pingIntervalMs ?? 25_000);
    this.pingTimer.unref();
  }

  stop(): void {
    this.hub.off("event", this.onEvent);
    this.hub.off("stream", this.onStream);
    this.hub.off("device.revoked", this.onRevoked);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.open.stop();
    for (const c of this.conns) c.socket.close(1001, "coordinator stopping");
    this.conns.clear();
  }

  connectedDeviceIds(): string[] {
    return [...new Set([...this.conns].map((c) => c.deviceId))];
  }

  /** The device has a synced connection that announced `capability`. */
  deviceHas(deviceId: string, capability: ClientCapability): boolean {
    for (const c of this.conns) {
      if (c.deviceId === deviceId && c.synced && c.capabilities.has(capability)) return true;
    }
    return false;
  }

  /** Send to the device's synced connections that announced `capability`; false when there are none. */
  sendToDevice(deviceId: string, capability: ClientCapability, msg: ServerToClient): boolean {
    let sent = false;
    for (const c of this.conns) {
      if (c.deviceId !== deviceId || !c.synced || !c.capabilities.has(capability)) continue;
      if (c.socket.readyState !== WsOpen) continue;
      this.sendTo(c, msg);
      sent = true;
    }
    return sent;
  }

  handleSocket(socket: WebSocket, device: AuthedDevice): void {
    const conn: ClientConn = {
      socket,
      deviceId: device.id,
      synced: false,
      alive: true,
      capabilities: new Set(),
      advertisesCapabilities: false,
    };
    this.conns.add(conn);
    socket.on("message", (raw) => {
      let msg: ClientToServer;
      try {
        msg = ClientToServer.parse(JSON.parse(raw.toString()));
      } catch (err) {
        this.log.debug({ err }, "invalid client frame");
        return;
      }
      try {
        this.onMessage(conn, msg);
      } catch (err) {
        this.log.error({ err }, "client frame handling failed");
      }
    });
    socket.on("pong", () => {
      conn.alive = true;
    });
    socket.on("close", () => {
      this.conns.delete(conn);
      this.open.dropConn(conn);
    });
    socket.on("error", (err) => this.log.debug({ err }, "client socket error"));
  }

  private onMessage(conn: ClientConn, msg: ClientToServer): void {
    switch (msg.type) {
      case "hello": {
        // A new hello starts over: earlier registrations and their requests end.
        this.open.dropConn(conn);
        conn.advertisesCapabilities = msg.capabilities !== undefined;
        conn.capabilities = new Set(
          CLIENT_CAPABILITIES.filter((name) => msg.capabilities?.includes(name)),
        );
        this.sync(conn, msg.cursor, msg.projectionId ?? null);
        return;
      }
      case "ping":
        this.sendTo(conn, { type: "pong" });
        return;
      case "presence":
        this.opts.presence.report(conn.deviceId, msg.presence);
        return;
      case "client.open.register":
        this.open.register(conn, msg.clientId, msg.layout);
        return;
      case "client.open.result":
        this.open.onResult(conn, msg);
        return;
    }
  }

  /**
   * Replay when every event after `cursor` is still retained; otherwise send a snapshot. Runs
   * synchronously so no event can be published between the query and the subscription.
   */
  private sync(conn: ClientConn, cursor: number | null, priorProjectionId: string | null): void {
    const current = this.store.currentSeq();
    const maxReplay = this.opts.maxReplay ?? 5000;
    const canReplay =
      cursor !== null &&
      cursor >= this.store.minRetainedSeq() &&
      cursor <= current &&
      current - cursor <= maxReplay &&
      (!conn.advertisesCapabilities || priorProjectionId === projectionIdFor(conn.capabilities));
    if (canReplay) {
      const events = this.store.eventsAfter(cursor, maxReplay + 1);
      this.sendTo(conn, {
        type: "replay",
        seq: current,
        events,
        apiLevel: WEB_API_LEVEL,
        minWebApiLevel: MIN_WEB_API_LEVEL,
        ...(conn.advertisesCapabilities
          ? {
              capabilities: [...conn.capabilities],
              projectionId: projectionIdFor(conn.capabilities),
            }
          : {}),
      });
    } else {
      this.sendTo(conn, {
        type: "snapshot",
        seq: current,
        state: this.store.syncState(),
        apiLevel: WEB_API_LEVEL,
        minWebApiLevel: MIN_WEB_API_LEVEL,
        ...(conn.advertisesCapabilities
          ? {
              capabilities: [...conn.capabilities],
              projectionId: projectionIdFor(conn.capabilities),
            }
          : {}),
      });
    }
    conn.synced = true;
  }

  private sendTo(conn: ClientConn, msg: ServerToClient): void {
    const s = conn.socket;
    if (s.readyState !== WsOpen) return;
    if (s.bufferedAmount > MAX_BUFFERED) {
      this.log.warn({ deviceId: conn.deviceId }, "client too slow; closing to force resync");
      s.close(1013, "too slow; reconnect with cursor");
      return;
    }
    s.send(JSON.stringify(projectClientMessage(msg, conn.capabilities)));
  }

  private broadcast(msg: ServerToClient): void {
    const encoded = new Map<string, string>();
    for (const c of this.conns) {
      if (!c.synced || c.socket.readyState !== WsOpen) continue;
      if (c.socket.bufferedAmount > MAX_BUFFERED) {
        c.socket.close(1013, "too slow; reconnect with cursor");
        continue;
      }
      const key = projectionIdFor(c.capabilities);
      let text = encoded.get(key);
      if (!text) {
        text = JSON.stringify(projectClientMessage(msg, c.capabilities));
        encoded.set(key, text);
      }
      c.socket.send(text);
    }
  }

  /** Send `force_logout` to every socket of a device and close them. */
  forceLogout(deviceId: string, reason: string): void {
    for (const c of [...this.conns]) {
      if (c.deviceId !== deviceId) continue;
      if (c.socket.readyState === WsOpen) {
        c.socket.send(JSON.stringify({ type: "force_logout", reason } satisfies ServerToClient));
      }
      c.socket.close(4401, reason);
      this.conns.delete(c);
      this.open.dropConn(c);
    }
  }

  private heartbeat(): void {
    for (const c of this.conns) {
      if (!c.alive) {
        c.socket.terminate();
        this.conns.delete(c);
        this.open.dropConn(c);
        continue;
      }
      c.alive = false;
      try {
        c.socket.ping();
      } catch {
        // closing
      }
    }
  }
}
