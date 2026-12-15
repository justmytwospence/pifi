import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * The scrolling document of a reader pane: the pane's height is fixed by its parent, this
 * scrolls inside it, so anything drawn after it (a pinned reply) never moves. The `@container`
 * is the pane's, set by the workspace.
 */
export function ReaderScroll({
  children,
  className,
  scrollRef,
}: {
  children: ReactNode;
  className?: string;
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={scrollRef}
      data-testid="reader-scroll"
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
    >
      <div className={cn("w-full min-w-0 px-4 py-4 @[40rem]:px-6 @[40rem]:py-5", className)}>
        {children}
      </div>
    </div>
  );
}
