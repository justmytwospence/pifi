import { ChevronDown } from "lucide-react";
import {
  Children,
  Fragment,
  forwardRef,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { cn } from "../../lib/cn";
import { CONTROL_CLASSES } from "./TextArea";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  /** "full" (default) fills its container; "auto" sizes to content for inline toolbars. */
  width?: "full" | "auto";
  /** Show as a chip reading `chip: value`; the native picker stays underneath. */
  chip?: string;
}

const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((c) => (typeof c === "string" || typeof c === "number" ? String(c) : ""))
    .join("");

/** The label of the `<option>` whose value is `value`, looking inside fragments and arrays. */
export function selectedOptionText(children: ReactNode, value: unknown): string {
  const want = String(value ?? "");
  for (const c of Children.toArray(children)) {
    if (!isValidElement(c)) continue;
    const el = c as ReactElement<{ value?: unknown; children?: ReactNode }>;
    if (el.type === Fragment) {
      const found = selectedOptionText(el.props.children, value);
      if (found) return found;
    } else if (el.type === "option" && String(el.props.value ?? text(el.props.children)) === want) {
      return text(el.props.children);
    }
  }
  return "";
}

/** Native select with the same look, focus ring and invalid state as TextInput. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, width = "full", chip, children, ...rest },
  ref,
) {
  if (chip !== undefined) {
    return (
      <span
        className={cn(
          "relative inline-flex h-control-sm max-w-64 min-w-0 shrink-0 items-center gap-1 rounded-field border border-border bg-surface px-2.5 text-subhead text-text hover:border-border-strong has-[select:focus-visible]:outline-2 has-[select:focus-visible]:outline-offset-1 has-[select:focus-visible]:outline-[var(--pifi-focus)] has-[select:disabled]:opacity-55",
          className,
        )}
      >
        <span aria-hidden className="shrink-0 text-muted">
          {chip}:
        </span>
        <span aria-hidden className="min-w-0 truncate font-semibold">
          {selectedOptionText(children, rest.value ?? rest.defaultValue)}
        </span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted" />
        <select
          ref={ref}
          {...rest}
          className="tap absolute inset-0 size-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
        >
          {children}
        </select>
      </span>
    );
  }
  return (
    <select
      ref={ref}
      className={cn(
        "tap block h-control min-w-0 px-2.5",
        width === "auto" ? "w-auto" : "w-full",
        CONTROL_CLASSES,
        className,
      )}
      {...rest}
    >
      {children}
    </select>
  );
});
