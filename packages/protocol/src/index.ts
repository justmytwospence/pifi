export * from "./adapter-preview.js";
export * from "./adapters.js";
export * from "./agent-wire.js";
export * from "./api.js";
export * from "./automation-work.js";
export * from "./backoff.js";
export * from "./branches.js";
export * from "./catalog.js";
export * from "./client-open.js";
export * from "./client-wire.js";
export * from "./config-file.js";
export * from "./contributions.js";
export * from "./decisions.js";
export * from "./entities.js";
export * from "./errors.js";
export * from "./events.js";
export * from "./github.js";
export * from "./host-activity.js";
export * from "./host-wire.js";
export * from "./ids.js";
export * from "./issues.js";
export * from "./ledger.js";
export * from "./media.js";
export * from "./notifications.js";
export * from "./policies.js";
export * from "./portable-dialog.js";
export * from "./program-status.js";
export * from "./project-settings.js";
export * from "./projection.js";
export * from "./repository-provider.js";
export * from "./scopes.js";
export * from "./session-feed.js";
export * from "./terminal-wire.js";
export * from "./titles.js";
export * from "./tool-view.js";
export * from "./ui.js";
export * from "./web-bridge.js";
export * from "./workspace-tools.js";

export const PROTOCOL_VERSION = 1;
/** Web/coordinator API level. Bump when the coordinator gains REST or WebSocket behavior a newer web app depends on. */
export const WEB_API_LEVEL = 30;
/** Oldest web app API level the coordinator still serves. Raise it when the coordinator drops or changes what older web apps use. Removing enrolment (0.47) left `external` and `place` absent, which older web apps treat as "not hand-started", so they keep working at 2. */
export const MIN_WEB_API_LEVEL = 2;
export const PI_SUPPORTED_RANGE = ">=1.4.0 <1.13.0";
/** Pi versions whose extension API carries the policy bridge (a subrange of the supported range). */
export const PI_POLICY_RANGE = ">=1.5.0 <1.13.0";
export const DEFAULT_PORT = 7400;
export const MARKERS = {
  done: "PIFI: DONE",
  blocked: "PIFI: BLOCKED",
  noChange: "PIFI: NO_CHANGE",
} as const;
