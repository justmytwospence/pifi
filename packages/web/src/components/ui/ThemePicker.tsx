import { type ReactNode, useId } from "react";
import { DEFAULT_THEME, type Scheme, themesFor } from "../../app/themeRegistry";
import { cn } from "../../lib/cn";

/** Theme choices for one scheme as cards with a live preview of each theme's colors. */
export function ThemePicker({
  legend,
  scheme,
  value,
  onChange,
  hint,
}: {
  legend: string;
  scheme: Scheme;
  value: string;
  onChange: (id: string) => void;
  hint?: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid={`theme-picker-${scheme}`}>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
        {themesFor(scheme).map((t) => (
          <label
            key={t.id}
            className={cn(
              "tap flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border p-2 text-sm",
              "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1",
              value === t.id ? "border-accent bg-accent-soft" : "border-border hover:bg-surface-2",
            )}
          >
            <input
              type="radio"
              name={name}
              value={t.id}
              checked={value === t.id}
              onChange={() => onChange(t.id)}
              className="sr-only"
            />
            <span
              aria-hidden
              data-scheme={scheme}
              data-theme={t.id}
              className="block rounded border border-border bg-bg p-1.5"
            >
              <span className="block rounded-sm bg-surface p-1.5">
                <span className="mb-1 block h-1.5 w-3/4 rounded-full bg-text" />
                <span className="mb-1.5 block h-1.5 w-1/2 rounded-full bg-muted" />
                <span className="flex gap-1">
                  <span className="size-2 rounded-full bg-accent" />
                  <span className="size-2 rounded-full bg-success" />
                  <span className="size-2 rounded-full bg-warning" />
                  <span className="size-2 rounded-full bg-danger" />
                </span>
              </span>
            </span>
            <span className="font-medium">
              {t.label}
              {t.id === DEFAULT_THEME[scheme] && <span className="text-muted"> (default)</span>}
            </span>
          </label>
        ))}
      </div>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </fieldset>
  );
}
