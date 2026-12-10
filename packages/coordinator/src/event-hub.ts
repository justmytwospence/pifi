import { EventEmitter } from "node:events";
import type {
  AttentionItem,
  CompletedUsageWatermark,
  DecisionRequest,
  EventEnvelope,
  ProjectSettingsManifest,
  Run,
  RuntimeState,
  Session,
  SessionOutcomeSnapshot,
  SessionSubscriber,
  StreamDelta,
  Task,
} from "@pifi/protocol";

/** Payload of `session.settled`: a session went from running/waiting_input to idle. */
export interface SessionSettled {
  session: Session;
  previousRuntime: RuntimeState;
  /** Present only when the idle projection carries usage refreshed for this settlement. */
  watermark?: CompletedUsageWatermark;
  aborted: boolean;
  lastAssistantText: string | null;
  /**
   * What this run itself said: null when it produced no reply (a provider error, for one).
   * Undefined when the host did not report the settle; `lastAssistantText` may then be older.
   */
  runText?: string | null;
  /** PiFi message ids that entered this run; null when the host did not say. */
  deliveryIds?: string[] | null;
  /**
   * Why the run ended when it ended on a failure: its last tool error, or the provider's error
   * or abort reason. Absent when it ended on a reply or the host did not say.
   */
  endReason?: string | null;
}

/**
 * Typed in-process events. Durable `event`s are published only after their transaction commits,
 * in `seq` order. Later services (dispatcher, runs, scheduler, notification router) subscribe here.
 */
export interface CoordinatorEventMap {
  /** A durable event, after commit. */
  event: [EventEnvelope];
  /** An ephemeral stream delta from a host. */
  stream: [StreamDelta];
  "session.settled": [SessionSettled];
  /** A wait on a session's reply resolved (after commit); every subscriber kind sees it. */
  "session.outcome": [{ subscriber: SessionSubscriber; snapshot: SessionOutcomeSnapshot }];
  /** A host completed `hello`. `reconnect` is false only for its first connection since start. */
  "host.connected": [{ hostId: string; reconnect: boolean }];
  "host.disconnected": [{ hostId: string }];
  /** A host reported a watched checkout's per-project Pi settings (`projectSettings` frame). */
  "projectSettings.reported": [
    { hostId: string; commonDir: string; settings: ProjectSettingsManifest },
  ];
  /** A task was upserted (`task` set) or deleted (`task` null). */
  "task.changed": [{ id: string; task: Task | null }];
  "run.changed": [Run];
  /** A durable inbox job committed; wake delivery without recapturing task state. */
  "messages.pending": [];
  "attention.raised": [AttentionItem];
  /** A decision request was answered (not snoozed); its requester reacts. */
  "decision.answered": [DecisionRequest];
  "attention.resolved": [AttentionItem];
  "device.revoked": [{ deviceId: string }];
  /** Presence (a client report, a host's input, or the away setting) changed. */
  "presence.changed": [];
}

export type CoordinatorEventName = keyof CoordinatorEventMap;

/**
 * Event hub. Listener exceptions are caught and reported through `onListenerError` so a faulty
 * subscriber never breaks the publisher or other subscribers.
 */
export class EventHub extends EventEmitter<CoordinatorEventMap> {
  onListenerError: (name: string, err: unknown) => void = () => {};

  constructor() {
    super();
    this.setMaxListeners(1000);
  }

  override emit(name: any, ...args: any[]): boolean {
    const listeners = this.rawListeners(name) as ((...a: unknown[]) => unknown)[];
    for (const fn of listeners) {
      try {
        const r = fn(...args);
        if (r && typeof (r as Promise<unknown>).catch === "function") {
          (r as Promise<unknown>).catch((err) => this.onListenerError(String(name), err));
        }
      } catch (err) {
        this.onListenerError(String(name), err);
      }
    }
    return listeners.length > 0;
  }
}
