import { createHash } from "node:crypto";
import {
  type ContinuationPolicy,
  canonicalPolicyJson,
  PiFiError,
  type PolicyRule,
} from "@pifi/protocol";
import type { CoordinatorContext } from "../context.js";
import { getService } from "../services.js";
import { requireUsableHost } from "../sessions/service.js";
import { builtinPolicyRules } from "./builtins.js";

export type PolicyLaunchInput = {
  sessionId: string | null;
  /**
   * The session that started this one, when one did: its session-scope rules bind what it
   * starts too, or starting a session would be a way out of them.
   */
  starterSessionId?: string | null;
  /**
   * The sessions above the starter in its family (the root, for a session started by a started
   * session): their rules bind it too. Present only when there are any, so the stamp of every
   * other session is unchanged.
   */
  ancestorSessionIds?: string[];
  profileId: string;
  continuation: ContinuationPolicy;
};
export type PolicyLaunchRequirement = {
  required: boolean;
  budgetAccountingRequired: boolean;
  ruleIds: string[];
  policyStamp: string;
};

export const POLICY_LAUNCH_UNAVAILABLE =
  "Policy enforcement needs an updated host and Pi 1.5. Existing sessions are not protected until restarted or reloaded.";

/** Static applicability only: this fence never evaluates CEL or grants authorization. */
export function policyLaunchRequirement(
  input: PolicyLaunchInput,
  rules: PolicyRule[],
  settingsRevision: number,
): PolicyLaunchRequirement {
  const applicable = rules
    .filter(
      (rule) =>
        rule.enabled &&
        (rule.scope === "server" ||
          (rule.scope === "profile" && rule.scopeId === input.profileId) ||
          (rule.scope === "session" &&
            rule.scopeId !== null &&
            (rule.scopeId === input.sessionId ||
              rule.scopeId === (input.starterSessionId ?? null) ||
              (input.ancestorSessionIds ?? []).includes(rule.scopeId)))),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const budgetAccountingRequired =
    input.continuation.enabled &&
    (input.continuation.maxTokens !== null || input.continuation.maxCostUsd !== null);
  const factory = builtinPolicyRules("1970-01-01T00:00:00.000Z");
  const ruleIds = applicable
    .filter((rule) => {
      if (budgetAccountingRequired) return true;
      const seeded = factory.find(
        (r) =>
          r.id === rule.id &&
          // Seeded request rules that only match a budget or the Desk's own actions do not make
          // every session require protection; the Desk itself always launches protected.
          (r.id === "continuation-hard-budget" ||
            r.id === "continuation-soft-budget" ||
            r.id === "overseer-confirm"),
      );
      return !(
        seeded &&
        rule.builtIn &&
        rule.scope === "server" &&
        rule.scopeId === null &&
        rule.phases.length === 1 &&
        rule.phases[0] === "request" &&
        rule.expression === seeded.expression
      );
    })
    .map((rule) => rule.id);
  const policyStamp = createHash("sha256")
    .update(
      canonicalPolicyJson({
        ...input,
        settingsRevision,
        rules: applicable.map(({ id, revision, scope, scopeId, enabled, phases, expression }) => ({
          id,
          revision,
          scope,
          scopeId,
          enabled,
          phases,
          expression,
        })),
      }),
    )
    .digest("hex");
  return {
    required: budgetAccountingRequired || ruleIds.length > 0,
    budgetAccountingRequired,
    ruleIds,
    policyStamp,
  };
}

/** The session whose session-scope rules also bind this one: the session that started it. */
export function starterSessionId(session: {
  startedBy?: { kind: string; sessionId?: string } | undefined;
}): string | null {
  return session.startedBy?.kind === "session" ? (session.startedBy.sessionId ?? null) : null;
}

type StartedSession = { startedBy?: { kind: string; sessionId?: string } | undefined };

/**
 * Every session above this one in its family, nearest first: its starter, that session's starter
 * and so on up to the root. Bounded, and stops at a cycle or a session that no longer exists.
 */
export function familyStarterIds(
  session: StartedSession,
  lookup: (id: string) => StartedSession | undefined,
): string[] {
  const ids: string[] = [];
  let current: StartedSession | undefined = session;
  for (let i = 0; i < 8 && current; i++) {
    const id = starterSessionId(current);
    if (!id || ids.includes(id)) break;
    ids.push(id);
    current = lookup(id);
  }
  return ids;
}

/** The family part of a session's policy launch input: its starter and the sessions above it. */
export function policyFamily(
  session: StartedSession,
  lookup: (id: string) => StartedSession | undefined,
): Pick<PolicyLaunchInput, "starterSessionId" | "ancestorSessionIds"> {
  const [starter = null, ...ancestors] = familyStarterIds(session, lookup);
  return {
    starterSessionId: starter,
    ...(ancestors.length ? { ancestorSessionIds: ancestors } : {}),
  };
}

/** Missing/uninitialized policies are unavailable, never an empty-rules exemption. */
export function currentPolicyLaunchRequirement(
  ctx: CoordinatorContext,
  input: PolicyLaunchInput,
): PolicyLaunchRequirement {
  const policies = getService(ctx, "policies");
  if (!policies) throw new PiFiError("unsupported_capability", "Policy service is unavailable.");
  return policies.launchRequirement(input);
}

export function assertPolicyLaunchHost(
  ctx: CoordinatorContext,
  hostId: string,
  requirement: PolicyLaunchRequirement,
  existingLiveSessionId?: string,
): void {
  requireUsableHost(ctx, hostId);
  if (!requirement.required) return;
  const host = ctx.store.hosts.require(hostId);
  const features = ctx.hostHub.negotiatedFeatures(hostId);
  const fail = () => {
    throw new PiFiError("unsupported_capability", POLICY_LAUNCH_UNAVAILABLE);
  };
  if (
    host.capabilities?.agentRequests !== true ||
    host.capabilities.policies !== true ||
    !features.has("agentRequests.v1") ||
    !features.has("policies.v1")
  )
    fail();
  if (!existingLiveSessionId) return;
  const session = ctx.store.sessions.require(existingLiveSessionId);
  const bridge = session.bridge;
  if (
    session.hostId !== hostId ||
    session.connectivity !== "connected" ||
    bridge?.policyState !== "active" ||
    !bridge.policyPhases.includes("tool_call") ||
    !bridge.policyPhases.includes("request") ||
    !bridge.runtimeId ||
    !bridge.nativeSessionId ||
    (session.nativeHandle !== null && session.nativeHandle.sessionId !== bridge.nativeSessionId) ||
    !ctx.store.db
      .prepare(`SELECT 1 FROM policy_runtime_boundaries
      WHERE session_id=? AND native_session_id=? AND runtime_id=? AND host_id=?`)
      .get(session.id, bridge.nativeSessionId, bridge.runtimeId, hostId)
  )
    fail();
}
