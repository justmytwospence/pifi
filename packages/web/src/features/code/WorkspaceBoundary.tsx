import type { ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { ErrorBoundary } from "../../components/ui/ErrorBoundary";

/**
 * Contains a crash to one secondary view (a document, the steps of a run, an inspector panel):
 * the conversation, its terminal and request dock, other sessions and sync keep working. Keyed by
 * `identity`, so another view starts clean. Nothing of the view's content is logged.
 */
export function WorkspaceBoundary({
  identity,
  children,
  onClose,
}: {
  identity: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <ErrorBoundary
      key={identity}
      redact
      fallback={(_error, reset) => (
        <div
          role="alert"
          data-testid="workspace-view-error"
          className="flex flex-col items-start gap-3 p-4 text-sm"
        >
          <p className="font-medium text-text">Couldn’t open this view</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={reset}>
              Retry
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
