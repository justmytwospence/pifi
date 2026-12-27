/**
 * Pi's blocking questions as PiFi interactions: who claims each dialog, how its answer reaches
 * Pi, and how it closes when the terminal, Pi or another answer gets there first.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  type AdapterSession,
  type ClaimedInteraction,
  genericClaim,
  type QueuedInteraction,
  type PiUiRequest as SdkUiRequest,
} from "@pifi/adapter-sdk";
import type {
  BridgeEvent,
  ManagedSession,
  PiDialogRequest,
  PiUiResponseBody,
  UiResolved,
} from "@pifi/pi-runtime";
import {
  type AnswerResult,
  checkPortableAnswer,
  type DevicePrompt,
  type Interaction,
  type InteractionResponse,
  newId,
  PiFiError,
  type PortableDialog,
  parsePortableDialog,
  type UINode,
  ui,
} from "@pifi/protocol";

export const QUEUED_ANSWER_SUMMARY = "Answered from your earlier form";
export const PI_CLOSED_SUMMARY = "Pi closed this question (timeout or abort)";
export const PI_EXITED_SUMMARY = "Pi exited before this question was answered";
export const UNSUPPORTED_TITLE = "Terminal-only interface requested";
export const UNSUPPORTED_TEXT =
  "An extension opened a terminal-only dialog. In RPC mode Pi gave it no answer, so the extension continued without one.";
export const TERMINAL_PROMPT_TITLE = "Waiting in the terminal";
export const TERMINAL_PROMPT_TEXT =
  "This dialog can only be answered in the terminal where Pi is running.";
export const TERMINAL_ANSWERED = "Answered in the terminal";
/** An answer from PiFi whose acknowledgement only arrived through a later attempt. */
export const HOST_ANSWERED = "Answered from PiFi";
export const DELIVERY_UNCONFIRMED = "Could not confirm delivery. Refresh session.";
export const INVALID_DIALOG_DIAGNOSTIC =
  "Pi sent a question PiFi could not read; answer it in the terminal.";

/** A typed dialog, answered without any adapter. */
export interface PortableClaim {
  kind: "portable";
  request: PiDialogRequest;
  dialog: PortableDialog;
}

export type DialogClaim = ClaimedInteraction | PortableClaim;

/** The claim of a typed dialog; null for a standard dialog or a declaration that does not parse. */
export function portableClaim(req: PiDialogRequest): PortableClaim | null {
  if (req.portable === undefined) return null;
  try {
    return { kind: "portable", request: req, dialog: parsePortableDialog(req.portable) };
  } catch {
    return null;
  }
}

/**
 * Deliver an answer to a dialog whose connector acknowledges it. `unknown`: it may or may not
 * have reached Pi; nothing is sent again. Throws when Pi definitely did not take it.
 */
export async function deliverAnswer(
  ms: ManagedSession,
  request: PiDialogRequest,
  response: PiUiResponseBody | InteractionResponse,
  attemptId: string,
): Promise<"accepted" | "closed" | "unknown"> {
  try {
    return await ms.answerTerminal(request.id, response, attemptId);
  } catch (err) {
    if (err instanceof PiFiError && err.code === "timeout") return "unknown";
    throw err;
  }
}

/** The dialog state of one live session. */
export interface DialogLive {
  rec: { id: string; readOnly: boolean };
  ms: ManagedSession | null;
  adapters: AdapterSession | null;
  claims: Map<string, DialogClaim>;
  /** Pi request id -> interaction id. */
  byPiRequest: Map<string, string>;
  /** Pi request id -> who closed it, recorded before the queued event lane reaches it. */
  closedRequests: Map<string, UiResolved["by"]>;
  /** Bind an uncertain attempt to its reply without keeping the reply itself. */
  attempts: Map<string, { fingerprint: string; attemptId: string }>;
  /** Terminal sessions: the open "waiting in the terminal" interaction. */
  terminalPrompt: string | null;
}

/** What the dialogs need from the supervisor. */
export interface DialogHost<L extends DialogLive> {
  live(sessionId: string): L | undefined;
  readOnly(sessionId: string): boolean;
  interaction(id: string): Interaction | undefined;
  pending(sessionId: string): Interaction[];
  /** Interactions of state `unsupported` that nothing has resolved. */
  openUnsupported(sessionId: string): Interaction[];
  insert(l: L, i: Interaction): void;
  update(current: Interaction, patch: Partial<Interaction>): Interaction;
  diagnostic(sessionId: string, message: string): void;
}

/** Drop what the host holds for a settled or expired interaction. */
export function forgetDialog(l: DialogLive, interactionId: string): void {
  l.claims.delete(interactionId);
  l.attempts.delete(interactionId);
  for (const [requestId, id] of l.byPiRequest) {
    if (id !== interactionId) continue;
    l.byPiRequest.delete(requestId);
    l.closedRequests.delete(requestId);
  }
}

export function clearDialogs(l: DialogLive): void {
  l.claims.clear();
  l.byPiRequest.clear();
  l.closedRequests.clear();
  l.attempts.clear();
}

const nowIso = () => new Date().toISOString();
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Human-readable summary of an answer. */
export function summarizeResponse(resp: InteractionResponse, presentation?: UINode): string {
  switch (resp.kind) {
    case "form": {
      const parts = Object.values(resp.values).map((v) =>
        typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : v.other,
      );
      const text = parts.filter((p) => p !== "").join("; ");
      return text ? `Answered: ${text}`.slice(0, 500) : "Answered";
    }
    case "confirm":
      return resp.confirmed ? "Confirmed" : "Declined";
    case "action": {
      const label = presentation ? findActionLabel(presentation, resp.actionId) : undefined;
      return label ?? resp.actionId;
    }
    case "cancel":
      return "Canceled";
  }
}

function findActionLabel(node: UINode, actionId: string): string | undefined {
  if (node.t === "actions") return node.actions.find((a) => a.id === actionId)?.label;
  if (node.t === "section") {
    for (const c of node.children) {
      const l = findActionLabel(c, actionId);
      if (l) return l;
    }
  }
  if (node.t === "tabs") {
    for (const tab of node.tabs) {
      for (const c of tab.children) {
        const l = findActionLabel(c, actionId);
        if (l) return l;
      }
    }
  }
  return undefined;
}

function toSdkRequest(req: PiDialogRequest): SdkUiRequest {
  const { type: _t, ...rest } = req;
  return rest as SdkUiRequest;
}

const UNSUPPORTED_ACTIONS = [
  { id: "abort", label: "Stop the run", tone: "danger" as const },
  { id: "message", label: "Send a message to Pi", tone: "primary" as const },
];

/** Presentation of an unsupported terminal-only `ctx.ui.custom()` call. */
export function unsupportedPresentation(): UINode {
  return ui.section(UNSUPPORTED_TITLE, [
    ui.text(UNSUPPORTED_TEXT),
    ui.actions(UNSUPPORTED_ACTIONS),
  ]);
}

/** Presentation of a dialog that can only be answered in a terminal session's terminal. */
export function terminalPromptPresentation(): UINode {
  return ui.section(TERMINAL_PROMPT_TITLE, [
    ui.text(TERMINAL_PROMPT_TEXT),
    ui.actions(UNSUPPORTED_ACTIONS),
  ]);
}

/** What a claim says about its dialog beyond how to draw it: its kind, the room it wants and its tool call. */
function claimFacts(
  outcome: ClaimedInteraction,
): Pick<Interaction, "kind" | "display" | "toolCallId"> {
  return {
    ...(outcome.claim.kind ? { kind: outcome.claim.kind } : {}),
    ...(outcome.claim.display ? { display: outcome.claim.display } : {}),
    ...(outcome.toolCallId ? { toolCallId: outcome.toolCallId } : {}),
  };
}

const isOpen = (i: Interaction) =>
  i.state === "pending" || (i.state === "unsupported" && i.resolution === null);

export class Dialogs<L extends DialogLive> {
  /** One answer at a time per interaction, even for callers that do not serialize. */
  private readonly answering = new Map<string, Promise<unknown>>();

  constructor(private readonly host: DialogHost<L>) {}

  /** A new dialog request from Pi. A replay of one that still has its card changes nothing. */
  async onDialog(l: L, req: PiDialogRequest): Promise<void> {
    const carded = l.byPiRequest.get(req.id);
    const card = carded ? this.host.interaction(carded) : undefined;
    if (card && isOpen(card)) return;
    // Typed dialogs never reach adapters, recognizers or queued answers.
    if (req.portable !== undefined) {
      this.onPortable(l, req);
      return;
    }
    const sdkReq = toSdkRequest(req);
    let outcome = l.adapters
      ? await l.adapters.onUiRequest(sdkReq)
      : ({
          kind: "claim",
          claim: genericClaim(sdkReq),
          adapterId: null,
          request: sdkReq,
        } as ClaimedInteraction);
    if (outcome.kind === "queued") {
      if (await this.sendQueued(l, req, outcome)) return;
      // The queued answer did not get through: ask the person, never send it again.
      if (!l.ms?.pendingUi.some((p) => p.id === req.id) || !l.adapters) return;
      outcome = await l.adapters.onUiRequest(sdkReq, { consumeQueuedAnswers: false });
      if (outcome.kind === "queued") return;
    }
    this.present(l, req, outcome, {
      adapterId: outcome.adapterId,
      ...claimFacts(outcome),
      title: outcome.claim.title,
      presentation: outcome.claim.presentation,
    });
  }

  private onPortable(l: L, req: PiDialogRequest): void {
    const claim = portableClaim(req);
    if (!claim) {
      // Local only: never an editor, and never an answer PiFi makes up.
      this.host.diagnostic(l.rec.id, INVALID_DIALOG_DIAGNOSTIC);
      this.present(l, req, null, {
        adapterId: null,
        title: TERMINAL_PROMPT_TITLE,
        presentation: terminalPromptPresentation(),
        state: "unsupported",
      });
      return;
    }
    const { dialog } = claim;
    this.present(l, req, claim, {
      adapterId: null,
      title: dialog.title,
      presentation: dialog.presentation,
      kind: dialog.kind,
      display: dialog.display,
      ...(dialog.toolCallId ? { toolCallId: dialog.toolCallId } : {}),
      ...(dialog.devicePrompt ? { devicePrompt: true as const } : {}),
    });
  }

  private present(
    l: L,
    req: PiDialogRequest,
    claim: DialogClaim | null,
    fields: Pick<Interaction, "adapterId" | "title" | "presentation"> & Partial<Interaction>,
  ): void {
    const at = nowIso();
    const interaction: Interaction = {
      id: newId("int"),
      sessionId: l.rec.id,
      revision: 1,
      source: { kind: "extension_ui", method: req.method, piRequestIds: [req.id] },
      state: "pending",
      resolution: null,
      createdAt: at,
      ...fields,
    };
    // Pi may already have closed it (fast timeout, terminal answer) while it was claimed.
    const stillPending = l.ms?.pendingUi.some((p) => p.id === req.id) ?? false;
    if (stillPending) {
      if (claim) l.claims.set(interaction.id, claim);
      l.byPiRequest.set(req.id, interaction.id);
    } else {
      const terminal = l.closedRequests.get(req.id) === "terminal";
      interaction.state = terminal ? "resolved" : "expired";
      interaction.resolution = terminal
        ? { by: "terminal", summary: TERMINAL_ANSWERED, at }
        : { by: "pi", summary: PI_CLOSED_SUMMARY, at };
    }
    this.host.insert(l, interaction);
  }

  /** Answer a dialog from an earlier form. False: it did not reach Pi (or may not have). */
  private async sendQueued(
    l: L,
    req: PiDialogRequest,
    queued: QueuedInteraction,
  ): Promise<boolean> {
    const at = nowIso();
    const card: Interaction = {
      id: newId("int"),
      sessionId: l.rec.id,
      revision: 1,
      source: { kind: "extension_ui", method: req.method, piRequestIds: [req.id] },
      adapterId: queued.adapterId,
      title: req.title.split("\n")[0] ?? req.title,
      presentation: ui.text(QUEUED_ANSWER_SUMMARY, "muted"),
      state: "resolved",
      resolution: { by: "host", summary: QUEUED_ANSWER_SUMMARY, at },
      createdAt: at,
    };
    const ms = l.ms;
    if (req.ack !== 1) {
      this.host.insert(l, card);
      if (ms?.isAlive) await ms.respondUi(req.id, queued.response);
      return true;
    }
    if (!ms?.isAlive) return true;
    const result = await deliverAnswer(ms, req, queued.response, randomUUID()).catch((err) => {
      this.host.diagnostic(l.rec.id, `A queued answer was not delivered: ${errorMessage(err)}`);
      return "unknown" as const;
    });
    if (result === "accepted") {
      this.host.insert(l, card);
      return true;
    }
    l.adapters?.discardQueuedFor(queued.originRequestId);
    return false;
  }

  /** RPC can flush a semantic tool update after the dialog it describes. Upgrade only an
   * unanswered generic presentation; never replay an answer or replace a plugin-owned claim. */
  async refreshGenericClaims(l: L): Promise<void> {
    const adapters = l.adapters;
    if (!adapters) return;
    for (const current of this.host.pending(l.rec.id)) {
      const previous = l.claims.get(current.id);
      if (previous?.kind !== "claim" || previous.adapterId !== null) continue;
      if (this.answering.has(current.id)) continue;
      const outcome = await adapters.onUiRequest(previous.request, { consumeQueuedAnswers: false });
      const latest = this.host.interaction(current.id);
      if (
        l.adapters !== adapters ||
        outcome.kind !== "claim" ||
        outcome.adapterId === null ||
        latest?.state !== "pending" ||
        latest.revision !== current.revision ||
        this.answering.has(current.id)
      )
        continue;
      l.claims.set(current.id, outcome);
      this.host.update(latest, {
        adapterId: outcome.adapterId,
        ...claimFacts(outcome),
        title: outcome.claim.title,
        presentation: outcome.claim.presentation,
      });
    }
  }

  onUiResolved(l: L, r: UiResolved): void {
    const interactionId = l.byPiRequest.get(r.id);
    if (!interactionId) {
      l.closedRequests.delete(r.id);
      return;
    }
    // The sender needs the winner until it has processed the receipt, even on a late ack.
    if (r.by === "host") return;
    const current = this.host.interaction(interactionId);
    if (!current || !isOpen(current)) {
      forgetDialog(l, interactionId);
      return;
    }
    l.adapters?.discardQueuedFor(r.id);
    this.close(l, current, r.by);
  }

  /** Someone else settled the dialog: record who, never an answer. */
  private close(l: L, current: Interaction, by: UiResolved["by"]): Interaction {
    forgetDialog(l, current.id);
    const at = nowIso();
    const resolution =
      by === "terminal"
        ? { by: "terminal", summary: TERMINAL_ANSWERED, at }
        : by === "host"
          ? { by: "host", summary: HOST_ANSWERED, at }
          : { by: "pi", summary: by === "pi" ? PI_CLOSED_SUMMARY : PI_EXITED_SUMMARY, at };
    // A local-only wait keeps its state; its resolution is what closes it.
    if (current.state === "unsupported") return this.host.update(current, { resolution });
    return this.host.update(current, {
      state: by === "terminal" || by === "host" ? "resolved" : "expired",
      resolution,
    });
  }

  /**
   * Answer an interaction. The check of id + revision + pending state is atomic with marking
   * it answered (callers serialize per session); a stale or second answer returns
   * `already_answered` with the current interaction and nothing reaches Pi.
   */
  async answer(
    sessionId: string,
    interactionId: string,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    const before = this.answering.get(interactionId) ?? Promise.resolve();
    const run = before
      .catch(() => {})
      .then(() => this.answerNow(sessionId, interactionId, revision, response, deviceId));
    this.answering.set(interactionId, run);
    try {
      return await run;
    } finally {
      if (this.answering.get(interactionId) === run) this.answering.delete(interactionId);
    }
  }

  private async answerNow(
    sessionId: string,
    interactionId: string,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    const current = this.host.interaction(interactionId);
    if (!current || current.sessionId !== sessionId) {
      throw new PiFiError("not_found", `Interaction ${interactionId} not found`);
    }
    if (this.host.readOnly(sessionId)) {
      throw new PiFiError("forbidden", "This session is read-only.");
    }
    if (current.state === "unsupported") {
      return this.answerUnsupported(current, revision, response, deviceId);
    }
    if (current.state !== "pending" || current.revision !== revision) {
      return { status: "already_answered", interaction: current };
    }
    const l = this.host.live(sessionId);
    const ms = l?.ms;
    const claimed = l?.claims.get(interactionId);
    const piRequestId =
      current.source.kind === "extension_ui" ? current.source.piRequestIds.at(-1) : undefined;
    // Only an adapter's claim needs the adapters.
    if (!l || !ms?.isAlive || !claimed || !piRequestId) return this.gone(l, current);
    const closedBy = l.closedRequests.get(piRequestId);
    if (closedBy)
      return { status: "already_answered", interaction: this.close(l, current, closedBy) };

    if (claimed.kind === "portable") {
      let answer: InteractionResponse;
      try {
        answer = checkPortableAnswer(claimed.dialog, response);
      } catch (err) {
        throw new PiFiError("invalid_request", errorMessage(err));
      }
      return this.send(l, ms, current, claimed.request, answer, answer, deviceId);
    }

    const adapters = l.adapters;
    if (!adapters) return this.gone(l, current);
    const out = await adapters.respond(claimed, response).catch((err: unknown) => {
      if (err instanceof Error && err.name === "InteractionResponseError") {
        throw new PiFiError("invalid_request", err.message);
      }
      throw err;
    });
    // Re-check after the async mapping: the terminal or Pi may have closed the dialog meanwhile.
    const latest = this.host.interaction(interactionId) ?? current;
    const lost = l.closedRequests.get(piRequestId);
    if (latest.state !== "pending" || latest.revision !== revision || lost) {
      adapters.discardQueuedFor(piRequestId);
      const interaction = latest.state === "pending" && lost ? this.close(l, latest, lost) : latest;
      return { status: "already_answered", interaction };
    }
    if (this.host.live(sessionId) !== l || l.ms !== ms || !ms.isAlive) {
      adapters.discardQueuedFor(piRequestId);
      return this.gone(l, latest);
    }
    if (out.kind === "reclaim") {
      adapters.discardQueuedFor(piRequestId);
      l.claims.set(interactionId, {
        kind: "claim",
        claim: out.claim,
        adapterId: null,
        request: out.request,
      });
      const reshown = this.host.update(latest, {
        adapterId: null,
        title: out.claim.title,
        presentation: out.claim.presentation,
      });
      throw new PiFiError(
        "conflict",
        "The adapter for this question failed; it is shown again as a generic form",
        { interaction: reshown, reason: out.reason },
      );
    }
    const request = { type: "extension_ui_request", ...claimed.request } as PiDialogRequest;
    if (request.ack === 1) {
      return this.send(l, ms, latest, request, out.response, response, deviceId);
    }
    let resolved: Interaction;
    try {
      resolved = this.resolve(latest, response, deviceId);
    } catch (err) {
      adapters.discardQueuedFor(piRequestId);
      if (err instanceof PiFiError && err.code === "already_answered") {
        return {
          status: "already_answered",
          interaction: this.host.interaction(interactionId) ?? latest,
        };
      }
      throw err;
    }
    forgetDialog(l, interactionId);
    if (!(await ms.respondUi(piRequestId, out.response))) adapters.discardQueuedFor(piRequestId);
    return { status: "answered", interaction: resolved };
  }

  /**
   * Deliver to an acknowledging connector and resolve only after it accepted. `wire` is what Pi
   * gets; `response` is what the person chose.
   */
  private async send(
    l: L,
    ms: ManagedSession,
    current: Interaction,
    request: PiDialogRequest,
    wire: PiUiResponseBody | InteractionResponse,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    if (l.ms !== ms || this.host.live(current.sessionId) !== l || !ms.isAlive) {
      l.adapters?.discardQueuedFor(request.id);
      return this.gone(l, current);
    }
    if (this.host.readOnly(current.sessionId)) {
      l.adapters?.discardQueuedFor(request.id);
      throw new PiFiError("forbidden", "This session is read-only.");
    }
    const fingerprint = createHash("sha256").update(JSON.stringify(wire)).digest("hex");
    let attempt = l.attempts.get(current.id);
    if (attempt?.fingerprint !== fingerprint) {
      attempt = { fingerprint, attemptId: randomUUID() };
      l.attempts.set(current.id, attempt);
    }
    const discard = () => l.adapters?.discardQueuedFor(request.id);
    const result = await deliverAnswer(ms, request, wire, attempt.attemptId).catch((err) => {
      discard();
      throw err;
    });
    if (result !== "accepted") discard();
    const latest = this.host.interaction(current.id) ?? current;
    if (latest.state !== "pending" || latest.revision !== current.revision) {
      if (latest.state !== "pending") forgetDialog(l, current.id);
      return { status: "already_answered", interaction: latest };
    }
    const closedBy = l.closedRequests.get(request.id);
    if (result === "unknown") {
      // What Pi still asks decides whether this can be answered again.
      if (closedBy)
        return { status: "already_answered", interaction: this.close(l, latest, closedBy) };
      throw new PiFiError("conflict", DELIVERY_UNCONFIRMED, { interaction: latest });
    }
    if (result === "closed") {
      return {
        status: "already_answered",
        interaction: this.close(l, latest, closedBy ?? "pi"),
      };
    }
    const resolved = this.resolve(latest, response, deviceId);
    forgetDialog(l, current.id);
    return { status: "answered", interaction: resolved };
  }

  private resolve(
    current: Interaction,
    response: InteractionResponse,
    deviceId: string,
  ): Interaction {
    return this.host.update(current, {
      state: response.kind === "cancel" ? "canceled" : "resolved",
      resolution: {
        by: deviceId,
        summary: summarizeResponse(response, current.presentation),
        at: nowIso(),
      },
    });
  }

  private gone(l: L | undefined, current: Interaction): AnswerResult {
    if (l) forgetDialog(l, current.id);
    const expired = this.host.update(current, {
      state: "expired",
      resolution: { by: "pi", summary: "Pi is no longer waiting for this answer", at: nowIso() },
    });
    return { status: "already_answered", interaction: expired };
  }

  private async answerUnsupported(
    current: Interaction,
    revision: number,
    response: InteractionResponse,
    deviceId: string,
  ): Promise<AnswerResult> {
    if (current.revision !== revision || current.resolution) {
      return { status: "already_answered", interaction: current };
    }
    if (response.kind !== "action" || !["abort", "message"].includes(response.actionId)) {
      throw new PiFiError(
        "invalid_request",
        "This interaction only offers: Stop the run, Send a message to Pi",
      );
    }
    const resolved = this.host.update(current, {
      resolution: {
        by: deviceId,
        summary: summarizeResponse(response, current.presentation),
        at: nowIso(),
      },
    });
    const l = this.host.live(current.sessionId);
    if (l) forgetDialog(l, current.id);
    if (response.actionId === "abort" && l?.ms?.isAlive) await l.ms.abort(true);
    return { status: "answered", interaction: resolved };
  }

  /** The private code of a pending device sign-in. Read on demand, never stored or logged. */
  async devicePrompt(
    sessionId: string,
    interactionId: string,
    revision: number,
  ): Promise<DevicePrompt | null> {
    const current = this.host.interaction(interactionId);
    if (!current || current.sessionId !== sessionId) {
      throw new PiFiError("not_found", `Interaction ${interactionId} not found`);
    }
    if (this.host.readOnly(sessionId)) {
      throw new PiFiError("forbidden", "This session is read-only.");
    }
    const l = this.host.live(sessionId);
    const ms = l?.ms;
    const claim = l?.claims.get(interactionId);
    const stale = () => {
      const latest = this.host.interaction(interactionId);
      return (
        latest?.state !== "pending" ||
        latest.revision !== revision ||
        !l ||
        this.host.live(sessionId) !== l ||
        l.ms !== ms ||
        !ms?.isAlive ||
        !claim ||
        l.claims.get(interactionId) !== claim ||
        (claim.kind === "portable" && l.closedRequests.has(claim.request.id))
      );
    };
    const conflict = () =>
      new PiFiError("conflict", "This sign-in is no longer waiting", {
        interaction: this.host.interaction(interactionId),
      });
    if (stale()) throw conflict();
    if (claim?.kind !== "portable" || !claim.dialog.devicePrompt) return null;
    const prompt = await ms!.readDevicePrompt(claim.request.id);
    if (stale()) throw conflict();
    return prompt && Date.parse(prompt.expiresAt) > Date.now() ? prompt : null;
  }

  onBridge(l: L, b: BridgeEvent): void {
    if (l.ms?.transport === "terminal") {
      this.onTerminalPrompt(l, b);
      return;
    }
    if (b.type !== "ui_prompt_start" || b.kind !== "custom") return;
    this.host.insert(l, {
      id: newId("int"),
      sessionId: l.rec.id,
      revision: 1,
      source: { kind: "unsupported_custom", title: b.title ?? null },
      adapterId: null,
      title: UNSUPPORTED_TITLE,
      presentation: unsupportedPresentation(),
      state: "unsupported",
      resolution: null,
      createdAt: nowIso(),
    });
  }

  /** Unanswered "Waiting in the terminal" items, which outlive a host-agent restart in the database. */
  private openTerminalPrompts(sessionId: string): Interaction[] {
    return this.host
      .openUnsupported(sessionId)
      .filter((i) => i.source.kind === "unsupported_custom" && i.title === TERMINAL_PROMPT_TITLE);
  }

  /**
   * Terminal sessions: a `custom()` interface (or any dialog, when remote answers are unavailable)
   * can only be answered in the terminal. Show that, and mark it answered when the prompt ends.
   * The open item's id is kept in memory, but a restarted host agent reattaches with none, so the
   * database is consulted too: a prompt that started before the restart and ends after it must
   * still be marked answered, and must not be shown twice.
   */
  private onTerminalPrompt(l: L, b: BridgeEvent): void {
    if (b.type === "ui_prompt_start") {
      if (b.kind === "custom" && b.remoteBacked) return;
      if (b.kind !== "custom" && l.ms?.remoteDialogs) return;
      if (l.terminalPrompt) return;
      const existing = this.openTerminalPrompts(l.rec.id)[0];
      if (existing) {
        l.terminalPrompt = existing.id;
        return;
      }
      const interaction: Interaction = {
        id: newId("int"),
        sessionId: l.rec.id,
        revision: 1,
        source: { kind: "unsupported_custom", title: b.title ?? null },
        adapterId: null,
        title: TERMINAL_PROMPT_TITLE,
        presentation: terminalPromptPresentation(),
        state: "unsupported",
        resolution: null,
        createdAt: nowIso(),
      };
      l.terminalPrompt = interaction.id;
      this.host.insert(l, interaction);
      return;
    }
    if (b.type === "ui_prompt_end") {
      const tracked = l.terminalPrompt ? this.host.interaction(l.terminalPrompt) : undefined;
      l.terminalPrompt = null;
      const open = tracked ? [tracked] : this.openTerminalPrompts(l.rec.id);
      for (const current of open) {
        if (current.resolution !== null) continue;
        this.host.update(current, {
          resolution: { by: "terminal", summary: TERMINAL_ANSWERED, at: nowIso() },
        });
      }
    }
  }
}
