import {
  type AnswerDecision,
  DecisionRequest,
  DecisionRequestInput,
  newId,
  PiFiError,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";

/**
 * Decision requests: a requester asks you to decide, and reacts to your answer. Core keeps the
 * record and its lifecycle and announces answers on the hub (`decision.answered`); it never looks
 * at who the requester is. See docs/automations.md.
 */
export class DecisionService {
  constructor(private readonly ctx: CoordinatorContext) {}

  /** Ask. Joins the caller's transaction. */
  request(input: DecisionRequestInput): DecisionRequest {
    const { store } = this.ctx;
    const parsed = DecisionRequestInput.parse(input);
    const ids = new Set(parsed.choices.map((c) => c.id));
    if (ids.size !== parsed.choices.length) {
      throw new PiFiError("invalid_request", "Decision choices need distinct ids");
    }
    const now = store.nowIso();
    const d: DecisionRequest = DecisionRequest.parse({
      ...parsed,
      id: newId("dcn"),
      state: "open",
      snoozedUntil: null,
      answer: null,
      delivery: { kind: "internal" },
      createdAt: now,
      updatedAt: now,
    });
    store.decisions.upsert(d);
    return d;
  }

  get(id: string): DecisionRequest {
    return this.ctx.store.decisions.require(id);
  }

  /** Open requests, oldest first; snoozed ones are left out unless asked for. */
  open(opts: { includeSnoozed?: boolean } = {}): DecisionRequest[] {
    const { store } = this.ctx;
    const now = store.nowIso();
    return store.decisions
      .list("state = 'open'", [], "created_at")
      .filter((d) => opts.includeSnoozed || !d.snoozedUntil || d.snoozedUntil <= now);
  }

  list(state: "open" | "all", limit = 100): DecisionRequest[] {
    if (state === "open") return this.open({ includeSnoozed: true }).slice(0, limit);
    // Only the newest are read, not every request ever made.
    return this.ctx.store.decisions.list(
      undefined,
      [],
      `created_at DESC LIMIT ${Math.max(1, Math.floor(limit))}`,
    );
  }

  /** Forget requests that were answered or withdrawn long ago. Returns how many. */
  prune(olderThanDays = 90): number {
    const { store } = this.ctx;
    const before = new Date(store.now().getTime() - olderThanDays * 86_400_000).toISOString();
    const old = store.decisions.list("state != 'open' AND updated_at < ?", [before]);
    store.tx(() => {
      for (const d of old) store.decisions.delete(d.id);
    });
    return old.length;
  }

  /**
   * Answer an open request with one of its choices. A snooze keeps it open and hidden until then;
   * anything else closes it and tells the requester (`decision.answered`, after commit).
   */
  answer(id: string, body: AnswerDecision, deviceId: string | null): DecisionRequest {
    const { store, hub } = this.ctx;
    return store.tx(() => {
      const d = store.decisions.require(id);
      if (d.state !== "open") {
        throw new PiFiError(
          "conflict",
          d.state === "withdrawn" ? "This no longer needs an answer" : "Already answered",
          { answer: d.answer },
        );
      }
      const choice = d.choices.find((c) => c.id === body.choice);
      if (!choice) throw new PiFiError("invalid_request", "That is not one of the choices");
      const now = store.now();
      if (choice.kind === "snooze") {
        const until = new Date(now.getTime() + (body.hours ?? 24) * 3_600_000).toISOString();
        const next = { ...d, snoozedUntil: until, updatedAt: now.toISOString() };
        store.decisions.upsert(next);
        return next;
      }
      const next: DecisionRequest = {
        ...d,
        state: "answered",
        snoozedUntil: null,
        answer: { choice: choice.id, kind: choice.kind, deviceId, at: now.toISOString() },
        updatedAt: now.toISOString(),
      };
      store.decisions.upsert(next);
      store.afterCommit(() => hub.emit("decision.answered", next));
      return next;
    });
  }

  /** The requester no longer needs an answer. Joins the caller's transaction. */
  withdraw(id: string): void {
    const { store } = this.ctx;
    const d = store.decisions.get(id);
    if (d?.state !== "open") return;
    store.decisions.upsert({ ...d, state: "withdrawn", updatedAt: store.nowIso() });
  }
}
