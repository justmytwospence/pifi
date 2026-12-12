import { createHash } from "node:crypto";
import { type AgentChannel, type BridgeCommandHeader, channelError } from "./agent-channel.js";

type Attempt = { id: string; runtimeId: string; nativeSessionId: string };
type Offer = {
  deliveryId: string;
  kind: "message" | "completion";
  text: string;
  mode: "steer" | "queue";
  holdUntil: string;
};
type Evidence = {
  deliveryId: string;
  attempt: Attempt;
  state: "not_seen" | "held" | "queued" | "appended" | "uncertain";
  proof: "live_memory" | "native_entry" | "none";
  safeToRetry: boolean;
  reason: "draft" | "dialog" | "effect_unknown" | null;
  effectiveMode: "steer" | "queue" | null;
  entryId: string | null;
};
type Known = { hash: string; evidence: Evidence };

export function createMessageDelivery(
  pi: any,
  options: {
    channel: AgentChannel;
    getContext: () => any | null;
    isDialogOpen: () => boolean;
    mode: "rpc" | "terminal";
    now?: () => number;
  },
): { close(): void } {
  const known = new Map<string, Known>();
  const locks = new Map<string, Promise<unknown>>();
  const now = options.now ?? Date.now;
  let closed = false;
  // Pi is busy (not idle) both while a run works and while it compacts or summarizes a branch
  // with no run. Only a run takes a steer or follow-up; track runs from their events.
  let runActive = false;
  let tracked = false;
  const on = (name: string, fn: (event: any) => void) => {
    try {
      pi.on(name, (event: any) => {
        try {
          if (!closed) fn(event);
        } catch {
          // never throw into Pi
        }
      });
      tracked = true;
    } catch {
      // No events: every busy session counts as working.
    }
  };
  const working = (ctx: any): boolean => !tracked || runActive || ctx?.signal !== undefined;
  // Accepted messages no run could take yet (Pi busy compacting): the bridge owes them to Pi
  // and gives them once a run or an idle session can act on them.
  type Owed = { offer: Offer; hash: string; attempt: Attempt };
  const waiting = new Map<string, Owed>();
  // Messages given to a run's queue. Stop (or Edit queue) clears Pi's queue, custom messages
  // included, so one still missing from the transcript when the run settles was dropped: the
  // bridge gives it again, or it would stay queued forever and its awaited reply never come.
  const inRun = new Map<string, Owed>();
  // Dropped by a Stop: given to the next run that starts, never starting one itself, or the Stop
  // would be undone a moment later by a turn nobody asked for.
  const afterStop = new Map<string, Owed>();
  let timer: ReturnType<typeof setInterval> | null = null;
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const startTimer = () => {
    if (timer) return;
    timer = setInterval(flush, 250);
    timer.unref?.();
  };
  const give = (owed: Owed, how: { triggerTurn: true } | { deliverAs: string }): boolean => {
    try {
      pi.sendMessage(
        {
          customType: owed.offer.kind === "message" ? "pifi-inbox" : "pifi-completion",
          content: owed.offer.text,
          display: true,
          details: {
            version: 1,
            deliveryId: owed.offer.deliveryId,
            offerHash: owed.hash,
            attemptId: owed.attempt.id,
          },
        },
        how,
      );
      return true;
    } catch {
      return false;
    }
  };
  const flush = () => {
    const ctx = options.getContext();
    if (closed || !ctx) return;
    const idle = ctx.isIdle?.();
    for (const [deliveryId, owed] of waiting) {
      const expired = now() >= Date.parse(owed.offer.holdUntil);
      const mode = expired ? "queue" : owed.offer.mode;
      let how: { triggerTurn: true } | { deliverAs: string };
      if (idle === false) {
        if (!working(ctx)) continue;
        how = { deliverAs: mode === "steer" ? "steer" : "followUp" };
      } else {
        // The same guards as a first offer to an idle session, without the host's hold.
        const draft = options.mode === "terminal" && !!ctx.ui?.getEditorText?.();
        if (options.isDialogOpen() || (draft && !expired)) continue;
        how = { triggerTurn: true };
      }
      waiting.delete(deliveryId);
      const sent = give(owed, how);
      if (sent && "deliverAs" in how) inRun.set(deliveryId, owed);
      known.set(deliveryId, {
        hash: owed.hash,
        evidence: sent
          ? evidence(deliveryId, owed.attempt, "queued", "live_memory", false, null, mode)
          : evidence(
              deliveryId,
              owed.attempt,
              "uncertain",
              "live_memory",
              false,
              "effect_unknown",
              mode,
            ),
      });
    }
    if (waiting.size === 0) stopTimer();
  };
  on("agent_start", () => {
    runActive = true;
    for (const [deliveryId, owed] of afterStop) waiting.set(deliveryId, owed);
    afterStop.clear();
    flush();
  });
  on("agent_settled", (event) => {
    runActive = false;
    const stopped = event?.aborted === true;
    for (const [deliveryId, owed] of inRun) {
      inRun.delete(deliveryId);
      let appended = false;
      try {
        appended = !!native(deliveryId, owed.hash, owed.attempt);
      } catch {
        appended = true; // a changed offer is not ours to give again
      }
      if (!appended) (stopped ? afterStop : waiting).set(deliveryId, owed);
    }
    if (waiting.size > 0) startTimer();
  });
  const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
  const validAttempt = (a: any): a is Attempt =>
    a &&
    typeof a.id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(a.id) &&
    id(a.runtimeId) &&
    id(a.nativeSessionId);
  const fence = (envelope: BridgeCommandHeader, requireReady = false) => {
    const c = options.channel.snapshot().configuration;
    if (
      closed ||
      !c ||
      c.runtimeId !== envelope.runtimeId ||
      c.nativeSessionId !== envelope.nativeSessionId ||
      c.bindingId !== envelope.bindingId
    )
      throw channelError("conflict", "Obsolete delivery binding");
    if (requireReady && !c.coordinatorConnected)
      throw channelError("host_unreachable", "Coordinator is disconnected");
  };
  const evidence = (
    deliveryId: string,
    attempt: Attempt,
    state: Evidence["state"],
    proof: Evidence["proof"],
    safeToRetry: boolean,
    reason: Evidence["reason"] = null,
    effectiveMode: Evidence["effectiveMode"] = null,
    entryId: string | null = null,
  ): Evidence => ({
    deliveryId,
    attempt,
    state,
    proof,
    safeToRetry,
    reason,
    effectiveMode,
    entryId,
  });
  const native = (deliveryId: string, hash: string, attempt: Attempt): Evidence | null => {
    const entries = options.getContext()?.sessionManager?.getEntries?.() ?? [];
    for (const entry of entries) {
      const m =
        entry?.type === "custom_message"
          ? (entry.message ?? entry)
          : entry?.type === "message"
            ? entry.message
            : null;
      if (
        (m?.customType === "pifi-inbox" || m?.customType === "pifi-completion") &&
        m.details?.version === 1 &&
        m.details.deliveryId === deliveryId &&
        id(m.details.attemptId) &&
        typeof m.details.offerHash === "string"
      ) {
        if (m.details.offerHash !== hash)
          throw channelError("conflict", "Delivery offer hash changed");
        return evidence(
          deliveryId,
          attempt,
          "appended",
          "native_entry",
          false,
          null,
          null,
          entry.id ?? null,
        );
      }
    }
    return null;
  };
  const serial = <T>(key: string, fn: () => T | Promise<T>): Promise<T> => {
    const previous = locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    locks.set(key, next);
    void next
      .finally(() => {
        if (locks.get(key) === next) locks.delete(key);
      })
      .catch(() => {});
    return next;
  };
  const validate = (args: any) => {
    if (
      !args ||
      !id(args.deliveryId) ||
      typeof args.offerHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(args.offerHash) ||
      !validAttempt(args.attempt)
    )
      throw channelError("invalid_request", "Invalid delivery status");
    const old = known.get(args.deliveryId);
    if (old && old.hash !== args.offerHash)
      throw channelError("conflict", "Delivery offer hash changed");
  };
  const status = (args: any, envelope: BridgeCommandHeader): Evidence => {
    validate(args);
    fence(envelope);
    const found = native(args.deliveryId, args.offerHash, args.attempt);
    if (found) {
      known.set(args.deliveryId, { hash: args.offerHash, evidence: found });
      return found;
    }
    const old = known.get(args.deliveryId);
    if (old && old.evidence.state !== "not_seen") return { ...old.evidence, attempt: args.attempt };
    const result =
      args.attempt.runtimeId === envelope.runtimeId &&
      args.attempt.nativeSessionId === envelope.nativeSessionId
        ? evidence(args.deliveryId, args.attempt, "not_seen", "live_memory", true)
        : evidence(args.deliveryId, args.attempt, "uncertain", "none", false, "effect_unknown");
    known.set(args.deliveryId, { hash: args.offerHash, evidence: result });
    return result;
  };
  const removeStatus = options.channel.registerCommand("delivery.status", (raw, envelope) => {
    const args = raw as any;
    return serial(args?.deliveryId ?? "", () => status(args, envelope));
  });
  const removeAccept = options.channel.registerCommand("delivery.accept", (raw, envelope) => {
    const args = raw as any;
    const offer: Offer = args?.offer;
    return serial(offer?.deliveryId ?? "", () => {
      if (
        !offer ||
        !id(offer.deliveryId) ||
        !["message", "completion"].includes(offer.kind) ||
        typeof offer.text !== "string" ||
        Buffer.byteLength(offer.text, "utf8") > 65536 ||
        !["steer", "queue"].includes(offer.mode) ||
        typeof offer.holdUntil !== "string" ||
        !Number.isFinite(Date.parse(offer.holdUntil)) ||
        new Date(offer.holdUntil).toISOString() !== offer.holdUntil ||
        Buffer.byteLength(JSON.stringify(offer), "utf8") > 98304
      )
        throw channelError("invalid_request", "Invalid delivery offer");
      const hash = createHash("sha256")
        .update(
          JSON.stringify([
            1,
            offer.deliveryId,
            offer.kind,
            offer.text,
            offer.mode,
            offer.holdUntil,
          ]),
        )
        .digest("hex");
      if (hash !== args.offerHash) throw channelError("conflict", "Delivery offer hash mismatch");
      const query = { deliveryId: offer.deliveryId, offerHash: hash, attempt: args.attempt };
      const existing = status(query, envelope);
      if (
        existing.state === "appended" ||
        existing.state === "queued" ||
        existing.state === "uncertain"
      )
        return existing;
      if (
        args.attempt.runtimeId !== envelope.runtimeId ||
        args.attempt.nativeSessionId !== envelope.nativeSessionId
      )
        throw channelError("conflict", "Delivery attempt identity mismatch");
      fence(envelope);
      const ctx = options.getContext();
      const idle = ctx?.isIdle?.();
      const expired = now() >= Date.parse(offer.holdUntil);
      const dialog = options.isDialogOpen();
      const draft = options.mode === "terminal" && !!ctx?.ui?.getEditorText?.();
      // Guard/context reads may expose a changed binding or connection. Recheck after them;
      // keep this final readiness/identity fence synchronous through the send invocation.
      fence(envelope, true);
      // A draft holds only an idle session: starting a turn would run under the user's hands.
      // A working session takes the message into (or after) its turn, which leaves the editor
      // alone. A dialog holds a working session until the hold expires (the turn takes the
      // message in later), and an idle one for as long as it is open: appended under it, the
      // message would only be a follow-up nothing ever acts on.
      if ((dialog && idle) || (!expired && (dialog || (draft && idle)))) {
        const result = evidence(
          offer.deliveryId,
          args.attempt,
          "held",
          "live_memory",
          true,
          dialog ? "dialog" : "draft",
        );
        known.set(offer.deliveryId, { hash, evidence: result });
        return result;
      }
      const mode = expired ? "queue" : offer.mode;
      const owed: Owed = { offer, hash, attempt: args.attempt };
      const queued = evidence(
        offer.deliveryId,
        args.attempt,
        "queued",
        "live_memory",
        false,
        null,
        mode,
      );
      // A busy session with no run (compacting, or summarizing a branch) cannot take it now: Pi
      // would append a steer or follow-up at once and start no turn on it, and starting a turn
      // would race the compaction. The bridge keeps it and gives it once a run or an idle
      // session can act on it.
      if (idle === false && !working(ctx)) {
        waiting.set(offer.deliveryId, owed);
        known.set(offer.deliveryId, { hash, evidence: queued });
        startTimer();
        return queued;
      }
      const uncertain = evidence(
        offer.deliveryId,
        args.attempt,
        "uncertain",
        "live_memory",
        false,
        "effect_unknown",
        mode,
      );
      known.set(offer.deliveryId, { hash, evidence: uncertain });
      // A draft left past the hold no longer protects an idle session: it starts a turn on
      // the message (the draft stays in the editor). Pi only appends a follow-up to an idle
      // session, so the message would never be acted on, and whoever awaits its reply would
      // get the user's next, unrelated turn. An open dialog still never gets a turn under it.
      const how =
        idle && !dialog && (!draft || expired)
          ? ({ triggerTurn: true } as const)
          : { deliverAs: mode === "steer" ? "steer" : "followUp" };
      if (!give(owed, how)) return uncertain;
      const result = native(offer.deliveryId, hash, args.attempt) ?? queued;
      if (result === queued && "deliverAs" in how) inRun.set(offer.deliveryId, owed);
      known.set(offer.deliveryId, { hash, evidence: result });
      return result;
    });
  });
  return {
    close() {
      closed = true;
      stopTimer();
      waiting.clear();
      inRun.clear();
      removeAccept();
      removeStatus();
    },
  };
}
