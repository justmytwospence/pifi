import { ChevronRight } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Link } from "react-router";
import { cn } from "../../lib/cn";
import { SwitchTrack } from "./Switch";

type Variant = "inset" | "plain";
type Tone = "warning" | "success" | "info" | "danger";

const VariantContext = createContext<Variant>("inset");

/**
 * A list of rows. On a phone "inset" is an inset-grouped card and "plain" a full-width list with
 * hairlines (tokens.css `.pifi-group`, `.pifi-item`); wide, both are today's bordered rows.
 */
export function List({
  variant = "inset",
  label,
  children,
  className,
}: {
  variant?: Variant;
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <VariantContext.Provider value={variant}>
      <ul
        aria-label={label}
        className={cn(
          variant === "inset" &&
            "pifi-group md:overflow-hidden md:rounded-lg md:border md:border-border md:bg-surface",
          "min-w-0",
          className,
        )}
      >
        {children}
      </ul>
    </VariantContext.Provider>
  );
}

/** A titled group: the heading, then its rows as a List. */
export function ListSection({
  title,
  count,
  tone,
  variant = "inset",
  children,
  className,
}: {
  title?: ReactNode;
  count?: number;
  tone?: Tone;
  variant?: Variant;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0", className)}>
      {title !== undefined && (
        <h2
          data-tone={tone}
          className={cn(
            variant === "inset" ? "pifi-group-title" : "pifi-section",
            "flex items-center gap-2 md:px-1 md:pt-4 md:pb-1.5 md:text-xs md:font-medium md:text-muted",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {count !== undefined && <span className="font-normal text-subtle">{count}</span>}
        </h2>
      )}
      <List variant={variant}>{children}</List>
    </section>
  );
}

const ROW_WIDE =
  "md:flex md:min-h-14 md:items-center md:gap-3 md:border-b md:border-border md:px-3 md:py-2 md:text-sm";

/** One row: a link (`to`), a button (`onPress`) or plain content. */
export function ListRow({
  to,
  state,
  onPress,
  leading,
  title,
  subtitle,
  value,
  trailing,
  chevron,
  tone,
  testId,
  className,
  ...rest
}: {
  to?: string;
  state?: unknown;
  onPress?: () => void;
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  tone?: "accent" | "danger";
  testId?: string;
  className?: string;
  "data-keyboard-item"?: boolean;
}) {
  const variant = useContext(VariantContext);
  const body = (
    <>
      {leading && (
        <span className="pifi-cell-tile md:flex md:size-5 md:items-center md:justify-center md:text-muted [&>svg]:size-[1.125rem]">
          {leading}
        </span>
      )}
      <span className="min-w-0 flex-1 text-left">
        <span
          className={cn(
            "block",
            tone === "accent" && "text-accent",
            tone === "danger" && "text-danger",
            !tone && "md:font-medium",
          )}
        >
          {title}
        </span>
        {subtitle && (
          <span className="block truncate text-footnote text-muted md:text-sm">{subtitle}</span>
        )}
      </span>
      {value !== undefined && (
        <span className="max-w-[58%] shrink-0 truncate text-muted">{value}</span>
      )}
      {trailing}
      {chevron && <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle" />}
    </>
  );
  const cls = cn(
    variant === "inset" ? "pifi-cell" : "pifi-item",
    ROW_WIDE,
    "w-full min-w-0 items-center",
    (to || onPress) && "tap active:bg-surface-2 md:hover:bg-surface-2",
    className,
  );
  const keyboard = rest["data-keyboard-item"] ? { "data-keyboard-item": true } : {};
  return (
    <li className="md:last:[&>*]:border-b-0">
      {to ? (
        <Link to={to} state={state} data-testid={testId} className={cls} {...keyboard}>
          {body}
        </Link>
      ) : onPress ? (
        <button type="button" onClick={onPress} data-testid={testId} className={cls} {...keyboard}>
          {body}
        </button>
      ) : (
        <div data-testid={testId} className={cls}>
          {body}
        </div>
      )}
    </li>
  );
}

/** A row whose control is a switch; the whole row toggles it. */
export function ListSwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const variant = useContext(VariantContext);
  return (
    <li>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          variant === "inset" ? "pifi-cell" : "pifi-item",
          ROW_WIDE,
          "tap w-full min-w-0 items-center text-left disabled:opacity-55",
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block">{label}</span>
          {description && (
            <span className="block text-footnote text-muted md:text-sm">{description}</span>
          )}
        </span>
        <SwitchTrack checked={checked} />
      </button>
    </li>
  );
}
