import type { Project, SessionLifecycleSettings } from "@pifi/protocol";
import { useResource } from "../../lib/useResource";
import { apiGet } from "../../sync/api";

/** A project's rule for its landed worktrees. */
export type LandedRule = "follow" | "remove" | "keep";

type LandedFields = Pick<Project, "removeLanded"> & { keepLanded?: boolean };

/** The rule a project's two fields give (`keepLanded` wins; absent on older coordinators). */
export function landedRuleOf(p: LandedFields): LandedRule {
  if (p.keepLanded) return "keep";
  return p.removeLanded ? "remove" : "follow";
}

/** The project fields a rule sets. */
export function landedRulePatch(rule: LandedRule): { removeLanded: boolean; keepLanded: boolean } {
  return { removeLanded: rule === "remove", keepLanded: rule === "keep" };
}

/** Whether the project's landed worktrees are removed, given the setting for every project. */
export function removesLanded(p: LandedFields, everywhere: boolean): boolean {
  const rule = landedRuleOf(p);
  return rule === "remove" || (rule === "follow" && everywhere);
}

/**
 * What turning a project's removal switch on or off sets: on removes always; off with the
 * setting for every project on keeps the project's worktrees, otherwise follows that setting.
 */
export function landedSwitchPatch(
  on: boolean,
  everywhere: boolean,
): { removeLanded: boolean; keepLanded: boolean } {
  return landedRulePatch(on ? "remove" : everywhere ? "keep" : "follow");
}

/** The label of the "follow" option, with the setting's current state when it is known. */
export function followLabel(everywhere: boolean | undefined): string {
  const base = "Follow the setting for every project";
  return everywhere === undefined ? base : `${base} (now ${everywhere ? "on" : "off"})`;
}

/** "Remove landed worktrees in every project" (Settings › Sessions); undefined until it loads. */
export function useRemoveEverywhere(): boolean | undefined {
  const res = useResource<SessionLifecycleSettings>(
    "/api/settings/sessions",
    (signal) => apiGet<SessionLifecycleSettings>("/api/settings/sessions", undefined, signal),
    { cache: true },
  );
  const v = res.data?.removeLandedWorktrees;
  return typeof v === "boolean" ? v : undefined;
}
