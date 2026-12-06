import type { Project, Scope } from "@pifi/protocol";
import { useId } from "react";
import { Select } from "../../components/ui/Select";
import { cn } from "../../lib/cn";
import { discoveryContext, discoveryProjects, scopeRepositoryLabel } from "./model";

export interface ScopeRepositoryProps {
  scope: Scope | null;
  projects: readonly Pick<Project, "id" | "name">[];
  projectId: string | null;
  onProjectChange: (projectId: string | null) => void;
  /** A scope control already names the scope (for example, in Board's header). */
  scopeLabelVisible?: boolean;
  /** Render a bare select in this class with a screen-reader-only label (a chip row). */
  selectClassName?: string;
  /** Show the select as a `Repository: value` chip (a toolbar). */
  chip?: boolean;
  className?: string;
}

/** A local refinement only. The caller owns query/selection and resets them on scope changes. */
export function ScopeRepository({
  scope,
  projects,
  projectId,
  onProjectChange,
  scopeLabelVisible = false,
  selectClassName,
  chip,
  className,
}: ScopeRepositoryProps) {
  const id = useId();
  const { coverage, fixedProjectId } = discoveryContext(scope, projects);
  const covered = discoveryProjects(scope, projects);
  const fixed = fixedProjectId ? covered.find((p) => p.id === fixedProjectId) : undefined;
  if (fixed && scope) {
    const label = scopeRepositoryLabel(scope, fixed, scopeLabelVisible);
    return label ? <span className={cn("text-sm", className)}>{label}</span> : null;
  }
  if (coverage === "pins" || covered.length === 0) return null;
  const selected = covered.some((p) => p.id === projectId) ? projectId : null;
  const options = (
    <>
      <option value="">All repositories</option>
      {covered.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name}
        </option>
      ))}
    </>
  );
  if (selectClassName)
    return (
      <>
        <label htmlFor={id} className="sr-only">
          Repository
        </label>
        <select
          id={id}
          className={cn(selectClassName, className)}
          value={selected ?? ""}
          onChange={(e) => onProjectChange(e.target.value || null)}
        >
          {options}
        </select>
      </>
    );
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <label htmlFor={id} className={chip ? "sr-only" : "text-sm font-medium"}>
        Repository
      </label>
      <Select
        id={id}
        chip={chip ? "Repository" : undefined}
        value={selected ?? ""}
        onChange={(e) => onProjectChange(e.target.value || null)}
      >
        {options}
      </Select>
    </div>
  );
}
