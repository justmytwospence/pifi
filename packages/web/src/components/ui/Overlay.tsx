import { X } from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useBreakpoint } from "../../app/useBreakpoint";
import { cn } from "../../lib/cn";
import { useDragDismiss } from "../../lib/useDragDismiss";
import { errorMessage } from "../../sync/api";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { ErrorState, InlineError } from "./states";
import { useFocusTrap, useScrollLock } from "./useFocusTrap";

export interface OverlayProps {
  open: boolean;
  onClose: () => void;
  /** Visible heading; also the accessible name. */
  title: ReactNode;
  /** Accessible description shown under the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** Sticky footer (actions). */
  footer?: ReactNode;
  /** Element to focus first (defaults to the first focusable). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Close when the backdrop is clicked (default true). */
  dismissOnBackdrop?: boolean;
  /** Extra header controls before the close button. */
  headerActions?: ReactNode;
  className?: string;
  /** No padding around the body (for content that draws its own edges). */
  flush?: boolean;
  /** Extra body classes. Additive only: it cannot override the padding, use `flush`. */
  bodyClassName?: string;
  /** Bottom sheet only: fill the viewport height. */
  fullHeight?: boolean;
  /** Dialog only: on a phone, a bottom sheet (default) or a centered alert. */
  phone?: "sheet" | "center";
}

type Placement = "right" | "bottom" | "center";

function Surface({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  initialFocus,
  dismissOnBackdrop = true,
  headerActions,
  className,
  flush,
  bodyClassName,
  fullHeight,
  style: givenStyle,
  placement: given,
  phone: phoneMode = "sheet",
}: OverlayProps & { placement: Placement; style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const isPhone = useBreakpoint() === "mobile";
  // On a phone a dialog is a bottom sheet, unless it is a short alert.
  const placement: Placement =
    isPhone && given === "center" && phoneMode === "sheet" ? "bottom" : given;
  const style = placement === given ? givenStyle : undefined;
  const alert = isPhone && placement === "center";
  const titleId = useId();
  const descId = useId();
  useFocusTrap(ref, open, onClose, initialFocus);
  useScrollLock(open);
  useDragDismiss(ref, open && placement === "bottom" && !fullHeight && dismissOnBackdrop, onClose);
  if (!open) return null;
  return createPortal(
    <div
      className={cn(
        "fixed inset-x-0 top-0 z-50 flex h-[var(--pifi-vh,100dvh)]",
        placement === "right" && "justify-end",
        placement === "bottom" && "items-end",
        placement === "center" && "items-center justify-center p-4",
      )}
    >
      <div
        className="pifi-fade-in absolute inset-0 bg-overlay"
        aria-hidden
        onClick={dismissOnBackdrop ? onClose : undefined}
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        style={style}
        className={cn(
          "relative flex flex-col bg-surface text-text shadow-pop outline-none",
          placement === "bottom" && "pifi-sheet-in",
          placement === "right" && "pifi-drawer-in",
          placement === "center" && "pifi-pop-in",
          placement === "right" && "h-full max-w-full border-l border-border safe-pt safe-pb",
          placement === "bottom" &&
            (fullHeight
              ? isPhone
                ? "mt-[calc(var(--safe-top)+0.5rem)] h-[calc(var(--pifi-vh,100dvh)-var(--safe-top)-0.5rem)] w-full rounded-t-sheet safe-pb"
                : "h-dvh w-full safe-pt safe-pb"
              : isPhone
                ? // A phone's sheet spans the screen and sits on its bottom edge.
                  "max-h-[calc(var(--pifi-vh,100dvh)-var(--safe-top)-1rem)] w-full rounded-t-sheet safe-pb"
                : "max-h-[90dvh] w-full rounded-t-xl border-t border-border safe-pb"),
          placement === "center" &&
            (alert
              ? "max-h-[min(90dvh,720px)] w-full max-w-[20rem] rounded-[1.75rem] border border-border"
              : "max-h-[min(90dvh,720px)] w-full max-w-lg rounded-xl border border-border"),
          className,
        )}
      >
        {placement === "bottom" && (isPhone || !fullHeight) && (
          <div className="flex h-4 shrink-0 items-end justify-center" aria-hidden>
            <div data-grabber className="h-[5px] w-9 rounded-full bg-border-strong" />
          </div>
        )}
        <div
          className={cn(
            "flex gap-2 px-4",
            // One of three headers: a phone's sheet (centred title beside the close button), a
            // phone's alert, or the bordered header of every other surface.
            isPhone && placement === "bottom"
              ? "min-h-12 items-center py-1.5"
              : alert
                ? "items-start pt-4 pb-1"
                : "items-start border-b border-border py-3",
          )}
        >
          {isPhone && placement === "bottom" && <span aria-hidden className="w-8 shrink-0" />}
          <div className={cn("min-w-0 flex-1", isPhone && placement === "bottom" && "text-center")}>
            <h2 id={titleId} className="text-title">
              {title}
            </h2>
            {description && (
              <p id={descId} className="text-sm text-muted">
                {description}
              </p>
            )}
          </div>
          {headerActions}
          {!alert &&
            (isPhone ? (
              <IconButton
                label="Close"
                size="sm"
                className="size-8 bg-surface-2 text-muted"
                icon={<X className="size-4" strokeWidth={2.5} />}
                onClick={onClose}
              />
            ) : (
              <IconButton label="Close" icon={<X className="size-4" />} onClick={onClose} />
            ))}
        </div>
        <div
          data-sheet-scroll
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-contain",
            !flush && "px-4 py-3",
            bodyClassName,
          )}
        >
          {children}
        </div>
        {footer && (
          <div
            className={cn(
              "flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3",
              isPhone && "border-transparent",
              alert && "flex-nowrap [&>button]:h-control-lg [&>button]:flex-1",
            )}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export interface DrawerProps extends OverlayProps {
  /** Width in px (default 520, the task drawer width). Never wider than the viewport. */
  width?: number;
}

/** Right-side drawer with focus trap, Escape to close, and focus returned to the trigger. */
export function Drawer({ width = 520, ...props }: DrawerProps) {
  return <Surface {...props} placement="right" style={{ width: `min(${width}px, 100vw)` }} />;
}

/** Bottom sheet for mobile; same accessibility behavior as Drawer. */
export function Sheet(props: OverlayProps) {
  return <Surface {...props} placement="bottom" />;
}

/** Centered modal dialog. */
export function Dialog(props: OverlayProps) {
  return <Surface {...props} placement="center" />;
}

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  error?: unknown;
  /** Heading for the error; renders a titled error panel instead of the plain message. */
  errorTitle?: string;
  danger?: boolean;
  /** Icon before the confirm label. */
  confirmIcon?: ReactNode;
  confirmDisabled?: boolean;
  /** Shown next to the actions when the confirm button is disabled. */
  disabledReason?: ReactNode;
  children?: ReactNode;
}

/**
 * Confirmation dialog. Never closes on its own: the caller closes it after the
 * server acknowledges (no optimistic success). It cannot be dismissed while busy.
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  onConfirm,
  busy,
  error,
  errorTitle,
  danger = true,
  confirmIcon,
  confirmDisabled,
  disabledReason,
  children,
}: ConfirmDialogProps) {
  return (
    <Dialog
      phone="center"
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissOnBackdrop={!busy}
      title={title}
      description={description}
      footer={
        <>
          {confirmDisabled && disabledReason && (
            <p className="mr-auto min-w-0 flex-1 basis-full text-xs text-muted sm:basis-auto">
              {disabledReason}
            </p>
          )}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            icon={confirmIcon}
            busy={busy}
            disabled={confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {children}
        {errorTitle ? (
          !!error && <ErrorState compact title={errorTitle} error={errorMessage(error)} />
        ) : (
          <InlineError error={error} />
        )}
      </div>
    </Dialog>
  );
}
