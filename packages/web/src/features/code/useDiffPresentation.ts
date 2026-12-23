import { type RefObject, useEffect, useRef, useState } from "react";
import { toast } from "../../components/ui/Toast";
import { useFilter } from "../../prefs";
import { errorMessage } from "../../sync/api";
import { codeApi } from "./api";
import type { WorkspaceDiff } from "./Changes";
import type { DiffScope } from "./commits";
import { type SessionContext, useElementWidth } from "./hooks";
import type { RichDiffProps } from "./RichDiffView";

/** A split diff needs this much width for two readable columns. */
export const SPLIT_MIN_WIDTH = 900;

type FileLines = null | "loading" | "unavailable" | string[];

/** Review comments go on what is still being worked on, never on a commit that is history. */
export function isCommentable(scope: DiffScope): boolean {
  return scope === "all" || scope === "uncommitted";
}

export interface DiffPresentation {
  /** On the element whose width decides between one column and two. */
  ref: RefObject<HTMLDivElement | null>;
  canSplit: boolean;
  layout: "unified" | "split";
  setLayout: (l: "unified" | "split") => void;
  wrap: boolean;
  setWrap: (w: boolean) => void;
  expand: RichDiffProps["expand"];
}

/**
 * How one file's diff is drawn, the same on every width: two columns where they fit (unless you
 * chose one), wrapped or not, and the unchanged lines between hunks, read when first asked for.
 * Those lines come from the file as it is now, so only a diff that ends at it is `expandable`.
 */
export function useDiffPresentation(
  ctx: SessionContext,
  diff: WorkspaceDiff,
  path: string,
  scope: DiffScope,
  expandable: boolean,
): DiffPresentation {
  const wsId = ctx.workspace?.id;
  const [layoutPref, setLayout] = useFilter<"unified" | "split">("diffLayout", "split");
  const [wrap, setWrap] = useFilter("diffWrap", false);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const canSplit = width >= SPLIT_MIN_WIDTH;

  const [content, setContent] = useState<FileLines>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Each file, scope and refresh starts over; lines read for an earlier one are not shown in it.
  const generation = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the lines belong to
  useEffect(() => {
    generation.current++;
    setContent(null);
    setExpanded(new Set());
  }, [diff.fetchedAt, wsId, path, scope]);

  const onExpand = (id: string) => {
    setExpanded((prev) => new Set(prev).add(id));
    if (content !== null || !wsId) return;
    const mine = generation.current;
    setContent("loading");
    codeApi.file(wsId, path).then(
      (c) => {
        if (mine !== generation.current) return;
        setContent(
          c.text !== null && !c.binary && !c.truncated
            ? c.text.replace(/\n$/, "").split("\n")
            : "unavailable",
        );
      },
      (e) => {
        if (mine !== generation.current) return;
        toast.error(errorMessage(e));
        setContent("unavailable");
      },
    );
  };

  return {
    ref,
    canSplit,
    layout: layoutPref === "split" && canSplit ? "split" : "unified",
    setLayout,
    wrap,
    setWrap,
    expand: expandable
      ? {
          available: content !== "unavailable",
          loading: content === "loading",
          lines: Array.isArray(content) ? content : null,
          expanded,
          onExpand,
        }
      : undefined,
  };
}
