import { z } from "zod";

/**
 * Decision requests: something asks you to decide, offers choices, and acts on your answer. A core
 * record, independent of who asks: an automation item at a gate today, an outside tool later.
 * Nothing here (or in how it is shown) depends on the requester's kind. See docs/automations.md.
 */

const Id = z.string().min(1);
const Iso = z.string();

/** Who asked. `kind` names the requester's family; core never branches on it. */
export const DecisionRequester = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
  id: Id.max(200),
});
export type DecisionRequester = z.infer<typeof DecisionRequester>;

/**
 * What a choice means to core: `continue` and `skip` answer the request; `snooze` keeps it open
 * and hidden until a time; `always` answers it and tells the requester to stop asking for this kind
 * of decision (a standing rule the requester keeps); `custom` is the requester's own.
 */
export const DecisionChoiceKind = z.enum(["continue", "snooze", "always", "skip", "custom"]);
export type DecisionChoiceKind = z.infer<typeof DecisionChoiceKind>;

export const DecisionChoice = z.object({
  /** Stable within the request; returned to the requester. */
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  kind: DecisionChoiceKind,
  label: z.string().min(1).max(60),
  description: z.string().max(300).nullable().default(null),
});
export type DecisionChoice = z.infer<typeof DecisionChoice>;

export const DecisionEvidence = z.object({
  label: z.string().min(1).max(60),
  value: z.string().max(2000),
  /** An absolute URL, or a path inside the web app. */
  url: z.string().max(2000).nullable().default(null),
});
export type DecisionEvidence = z.infer<typeof DecisionEvidence>;

export const DecisionAnswer = z.object({
  choice: z.string(),
  kind: DecisionChoiceKind,
  /** The device that answered, or null for an answer core gave itself (a withdrawn requester). */
  deviceId: Id.nullable(),
  at: Iso,
});
export type DecisionAnswer = z.infer<typeof DecisionAnswer>;

export const DecisionRequest = z.object({
  id: Id,
  requester: DecisionRequester,
  /** The project it concerns, for filtering; null when it has none. */
  projectId: Id.nullable(),
  /**
   * The session it concerns, when there is one: it is then shown with that session (and the
   * session that started it) wherever the session already asks for you, instead of on its own.
   */
  sessionId: Id.nullable().default(null),
  title: z.string().min(1).max(300),
  /** What is being asked and why, as plain text. */
  body: z.string().max(4000),
  evidence: z.array(DecisionEvidence).max(20),
  choices: z.array(DecisionChoice).min(1).max(8),
  state: z.enum(["open", "answered", "withdrawn"]),
  /** Open but hidden until this time (a `snooze` choice). */
  snoozedUntil: Iso.nullable(),
  answer: DecisionAnswer.nullable(),
  /**
   * How the answer reaches the requester. `internal`: a coordinator service listens for it.
   * (An outside requester will add its own way; nothing else in the record changes.)
   */
  delivery: z.object({ kind: z.literal("internal") }),
  /** The requester's own data, returned to it untouched; never shown. */
  data: z.unknown().optional(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type DecisionRequest = z.infer<typeof DecisionRequest>;

/** What a requester supplies to ask. */
export const DecisionRequestInput = DecisionRequest.pick({
  requester: true,
  projectId: true,
  sessionId: true,
  title: true,
  body: true,
  evidence: true,
  choices: true,
  data: true,
});
export type DecisionRequestInput = z.input<typeof DecisionRequestInput>;

/** POST /api/decisions/:id/answer */
export const AnswerDecision = z
  .object({
    choice: z.string().min(1),
    /** For a snooze choice: how long (default 24 hours). */
    hours: z.number().int().min(1).max(720).optional(),
  })
  .strict();
export type AnswerDecision = z.infer<typeof AnswerDecision>;

export const DecisionList = z.object({ decisions: z.array(DecisionRequest) });
export type DecisionList = z.infer<typeof DecisionList>;

/** The four standard choices, for requesters that want them as they are. */
export const STANDARD_CHOICES: Record<
  Exclude<DecisionChoiceKind, "custom">,
  z.input<typeof DecisionChoice>
> = {
  continue: { id: "continue", kind: "continue", label: "Continue" },
  snooze: { id: "snooze", kind: "snooze", label: "Snooze" },
  always: { id: "always", kind: "always", label: "Always" },
  skip: { id: "skip", kind: "skip", label: "Skip" },
};
