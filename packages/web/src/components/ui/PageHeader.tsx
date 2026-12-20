import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * The page title's type: large on touch screens, compact with a mouse, and inline (17 px, as iOS
 * does at compact height) on a phone on its side.
 */
export const TITLE =
  "truncate text-large-title leading-7 font-bold tracking-tight pointer-fine:text-base pointer-fine:leading-6 short:text-title short:leading-6";

/**
 * One header pattern for every list page: a title row with its actions (or a search field that
 * takes the row's place), then the page's own rows such as filter chips.
 */
export function PageHeader({
  title,
  actions,
  search,
  children,
  className,
}: {
  /** The caller's own heading element. */
  title: ReactNode;
  actions?: ReactNode;
  /** While set, the field and a Cancel button replace the title row. */
  search?: { field: ReactNode; onCancel: () => void; cancelTestId?: string } | null;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("shrink-0 bg-bg px-3.5 pt-1.5 pointer-fine:px-3", className)}>
      <div className="flex h-11 min-w-0 items-center gap-1">
        {search ? (
          <>
            {search.field}
            <button
              type="button"
              data-testid={search.cancelTestId}
              onClick={search.onCancel}
              className="tap shrink-0 px-2 text-callout font-medium text-accent"
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {title}
            {actions}
          </>
        )}
      </div>
      {children}
    </div>
  );
}
