import type { MessageService } from "./agents/messages.js";
import type { AgentService } from "./agents/service.js";
import type { SessionOutcomeService } from "./agents/session-outcomes.js";
import type { NotificationReconciler } from "./attention/notifications.js";
import type { Scheduler } from "./automations/scheduler.js";
import type { AutomationService } from "./automations/service.js";
import type { AutomationEngine } from "./automations/work/engine.js";
import type { CacheAlertService } from "./cache-alerts.js";
import type { CheckoutProvisionService } from "./checkout-provision.js";
import type { ConfigService } from "./config/service.js";
import type { CoordinatorContext } from "./context.js";
import type { DecisionService } from "./decisions/service.js";
import type { GitHubService } from "./github.js";
import type { IssueWorkService } from "./issue-work.js";
import type { OverlapService } from "./overlaps.js";
import type { OverseerService } from "./overseer/service.js";
import type { PolicyService } from "./policies/service.js";
import type { ProjectCatalog } from "./project-catalog.js";
import type { PushService } from "./push.js";
import type { RepositoryIssuesService } from "./repository-issues.js";
import type { ScopeSourceService } from "./scope-sources.js";
import type { SessionSleepService } from "./session-sleep.js";
import type { Dispatcher } from "./tasks/dispatcher.js";
import type { RunsService } from "./tasks/runs.js";
import type { WorkspaceLifecycleService } from "./workspace-lifecycle.js";

/** Built-in services registered in `ctx.services` by `createCoordinator`. */
export interface BuiltinServices {
  config: ConfigService;
  github: GitHubService;
  policies: PolicyService;
  agents: AgentService;
  messages: MessageService;
  overlaps: OverlapService;
  sessionOutcomes: SessionOutcomeService;
  overseer: OverseerService;
  dispatcher: Dispatcher;
  runs: RunsService;
  automations: AutomationService;
  scheduler: Scheduler;
  automationEngine: AutomationEngine;
  decisions: DecisionService;
  push: PushService;
  notifications: NotificationReconciler;
  catalog: ProjectCatalog;
  checkoutProvision: CheckoutProvisionService;
  cacheAlerts: CacheAlertService;
  workspaceLifecycle: WorkspaceLifecycleService;
  sessionSleep: SessionSleepService;
  scopeSources: ScopeSourceService;
  issueWork: IssueWorkService;
  repositoryIssues: RepositoryIssuesService;
}

/** Typed lookup of a built-in service (undefined before `start()` registers it). */
export function getService<K extends keyof BuiltinServices>(
  ctx: CoordinatorContext,
  name: K,
): BuiltinServices[K] | undefined {
  return ctx.services.get(name) as BuiltinServices[K] | undefined;
}

/** Like `getService` but throws when missing. */
export function requireService<K extends keyof BuiltinServices>(
  ctx: CoordinatorContext,
  name: K,
): BuiltinServices[K] {
  const s = getService(ctx, name);
  if (!s) throw new Error(`Service ${name} is not registered`);
  return s;
}
