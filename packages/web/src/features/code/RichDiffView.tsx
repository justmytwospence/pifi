import { Trash2, UnfoldVertical } from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode, useMemo } from "react";
import type { DiffFile, DiffLine } from "../../components/intent/diff";
import { IconButton } from "../../components/ui/IconButton";
import type { ReviewComment } from "../../drafts";
import { cn } from "../../lib/cn";
import { langFor, type Token, useHighlight } from "../../lib/highlight";
import {
  type Cell,
  diffLineKey,
  expandGap,
  type Gap,
  gapsOf,
  hunksOf,
  placeReviewComments,
  type Range,
  segments,
  sideTexts,
  splitRows,
  unifiedRows,
} from "./richDiff";

export interface RichDiffProps {
  file: DiffFile;
  layout: "unified" | "split";
  wrap: boolean;
  /** Commenting is on when set: a line is a button. */
  onLineClick?: (line: DiffLine) => void;
  /** Comments on this file's lines, drawn under the line they belong to. */
  comments?: ReviewComment[];
  onRemoveComment?: (id: string) => void;
  /** Showing the unchanged lines between hunks. */
  expand?: {
    available: boolean;
    loading: boolean;
    /** The file's current lines, once read. */
    lines: string[] | null;
    expanded: Set<string>;
    onExpand: (gapId: string) => void;
  };
}

const MARKER: Record<DiffLine["kind"], string> = {
  add: "+",
  del: "-",
  context: " ",
  hunk: "",
  meta: "",
};

const GUTTER_BG: Record<DiffLine["kind"], string> = {
  add: "bg-diff-add",
  del: "bg-diff-del",
  hunk: "bg-diff-hunk",
  context: "bg-surface",
  meta: "bg-surface",
};

function lineNo(l: DiffLine): number | null {
  return l.newLine ?? l.oldLine;
}

/** A line's text as styled pieces: syntax colors, and a stronger tint on the changed words. */
function Code({
  text,
  tokens,
  emph,
  tone,
}: {
  text: string;
  tokens: Token[] | undefined;
  emph: Range | null;
  tone: "add" | "del" | "none";
}) {
  const parts = segments(text, tokens, emph);
  if (parts.length === 0) return <> </>;
  return (
    <>
      {parts.map((s, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: pieces are positional
          key={i}
          style={s.style as CSSProperties | undefined}
          className={
            s.emph
              ? cn("rounded-[2px]", tone === "add" ? "bg-diff-add-strong" : "bg-diff-del-strong")
              : undefined
          }
        >
          {s.text}
        </span>
      ))}
    </>
  );
}

function CommentCard({
  comment,
  onRemove,
}: {
  comment: ReviewComment;
  onRemove?: (id: string) => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-bg px-3 py-2 font-sans text-sm whitespace-normal">
      <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{comment.text}</p>
      {onRemove && (
        <IconButton
          size="sm"
          label="Remove comment"
          icon={<Trash2 className="size-3.5" />}
          onClick={() => onRemove(comment.id)}
        />
      )}
    </div>
  );
}

function GapRow({
  gap,
  expand,
  colSpan,
}: {
  gap: Gap;
  expand: RichDiffProps["expand"];
  colSpan: number;
}) {
  const can = !!expand?.available && (gap.count === null || gap.count > 0);
  if (!can && !gap.header) return null;
  const label =
    gap.count === null
      ? "Show rest of file"
      : `Show ${gap.count} unchanged ${gap.count === 1 ? "line" : "lines"}`;
  return (
    <tr className="bg-diff-hunk text-muted">
      <td colSpan={colSpan} className="p-0">
        <div className="sticky left-0 flex w-max max-w-full min-w-0 items-center gap-2 px-2 py-0.5">
          {can && (
            <button
              type="button"
              disabled={expand?.loading}
              onClick={() => expand?.onExpand(gap.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 font-sans text-xs text-accent hover:bg-surface-2 disabled:opacity-60 phone:py-2"
            >
              <UnfoldVertical aria-hidden className="size-3.5" />
              {expand?.loading ? "Loading…" : label}
            </button>
          )}
          {gap.header && <span className="truncate whitespace-pre">{gap.header}</span>}
        </div>
      </td>
    </tr>
  );
}

/**
 * A file's diff: syntax highlighted, with the changed words of a changed line emphasized, as
 * one unified column or two side by side, with gaps that open, and review comments inline.
 */
export function RichDiff({
  file,
  layout,
  wrap,
  onLineClick,
  comments,
  onRemoveComment,
  expand,
}: RichDiffProps) {
  const hunks = useMemo(() => hunksOf(file), [file]);
  const sides = useMemo(() => sideTexts(hunks), [hunks]);
  const known = expand?.lines?.length ?? null;
  const gaps = useMemo(() => {
    const all = gapsOf(hunks, known);
    const trailing = all.at(-1);
    return all.filter(
      (g) => g !== trailing || (!!expand?.available && (g.count === null || g.count > 0)),
    );
  }, [hunks, known, expand?.available]);
  const pairRows = useMemo(
    () => (layout === "split" ? splitRows(hunks, gaps) : []),
    [hunks, gaps, layout],
  );
  const lineRows = useMemo(
    () => (layout === "unified" ? unifiedRows(hunks, gaps) : []),
    [hunks, gaps, layout],
  );
  const lang = langFor(file.path);
  const oldTok = useHighlight(sides.oldText, lang);
  const newTok = useHighlight(sides.newText, lang);
  const fullTok = useHighlight(expand?.lines?.join("\n") ?? "", expand?.lines ? lang : null);
  // Every line on screen, the opened gaps' included, so a comment is placed where it shows.
  const shownLines = useMemo(() => {
    const out = hunks.flatMap((h) => h.lines);
    if (expand?.lines)
      for (const g of gaps) if (expand.expanded.has(g.id)) out.push(...expandGap(g, expand.lines));
    return out;
  }, [hunks, gaps, expand?.lines, expand?.expanded]);
  const placement = useMemo(
    () => placeReviewComments(comments ?? [], shownLines),
    [comments, shownLines],
  );

  if (file.status === "binary") {
    return (
      <section
        aria-label={`Diff of ${file.path}`}
        className="min-w-0 overflow-hidden rounded-lg border border-border bg-surface"
      >
        <p className="px-3 py-2 text-sm text-muted">Binary file not shown.</p>
      </section>
    );
  }

  const tokensFor = (l: DiffLine): Token[] | undefined => {
    const own = l.kind === "del" ? sides.oldIndex.get(l) : sides.newIndex.get(l);
    if (own !== undefined) return (l.kind === "del" ? oldTok : newTok)?.[own];
    return l.newLine !== null ? fullTok?.[l.newLine - 1] : undefined;
  };

  // Each comment is drawn once, under the line it was written on (found again if it moved).
  const drawn = new Set<string>();
  const commentRows = (
    l: DiffLine | null | undefined,
    colSpan: number,
    other?: DiffLine | null,
  ) => {
    if (!l || !comments?.length) return null;
    const mine = [
      ...(placement.placed.get(diffLineKey(l)) ?? []),
      ...(other && other !== l ? (placement.placed.get(diffLineKey(other)) ?? []) : []),
    ].filter((c) => !drawn.has(c.id));
    if (mine.length === 0) return null;
    for (const c of mine) drawn.add(c.id);
    return (
      <tr>
        <td colSpan={colSpan} className="p-0">
          <div className="sticky left-0 flex max-w-2xl flex-col gap-2 p-2">
            {mine.map((c) => (
              <CommentCard key={c.id} comment={c} onRemove={onRemoveComment} />
            ))}
          </div>
        </td>
      </tr>
    );
  };

  const withExpanded = (gap: Gap, render: (line: DiffLine) => ReactNode, colSpan: number) => {
    if (expand?.lines && expand.expanded.has(gap.id)) {
      return expandGap(gap, expand.lines).map((l) => render(l));
    }
    return <GapRow gap={gap} expand={expand} colSpan={colSpan} />;
  };

  const unifiedLine = (cell: Cell, key: string) => {
    const l = cell.line;
    const selectable =
      !!onLineClick && (l.kind === "add" || l.kind === "del" || l.kind === "context");
    const tone = l.kind === "add" ? "add" : l.kind === "del" ? "del" : "none";
    const code = <Code text={l.text} tokens={tokensFor(l)} emph={cell.emph} tone={tone} />;
    return (
      <Fragment key={key}>
        <tr
          className={cn(
            "group",
            l.kind === "add" && "bg-diff-add",
            l.kind === "del" && "bg-diff-del",
            l.kind === "meta" && "text-muted",
          )}
        >
          <td
            className={cn(
              "sticky left-0 z-[1] w-[6.25rem] min-w-[6.25rem] select-none whitespace-nowrap p-0",
              GUTTER_BG[l.kind],
            )}
          >
            <span className="flex">
              <span className="w-10 shrink-0 border-r border-border px-1.5 text-right text-subtle tabular-nums">
                {l.oldLine ?? ""}
              </span>
              <span className="w-10 shrink-0 border-r border-border px-1.5 text-right text-subtle tabular-nums">
                {l.newLine ?? ""}
              </span>
              <span
                aria-hidden
                className={cn(
                  "relative w-5 shrink-0 text-center",
                  l.kind === "add" && "text-success",
                  l.kind === "del" && "text-danger",
                )}
              >
                {selectable && l.kind === "context" ? (
                  <>
                    <span className="group-hover:opacity-0">{MARKER[l.kind]}</span>
                    <span className="absolute inset-0 text-accent opacity-0 group-hover:opacity-100">
                      +
                    </span>
                  </>
                ) : (
                  MARKER[l.kind]
                )}
              </span>
              {(l.kind === "add" || l.kind === "del") && (
                <span className="sr-only">{l.kind === "add" ? "added" : "deleted"}</span>
              )}
            </span>
          </td>
          <td className={cn("pr-3", wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre")}>
            {selectable ? (
              <button
                type="button"
                data-diff-line={lineNo(l) ?? undefined}
                // Keyboard focus scrolls the line into view clear of the sticky gutter.
                className={cn(
                  "block w-full scroll-ml-[6.25rem] cursor-pointer text-left hover:underline focus-visible:underline",
                  wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre",
                )}
                // A pointer click must not scroll the diff sideways (the button spans the whole
                // long line): skip the focus scroll, then focus in place.
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.currentTarget.focus({ preventScroll: true });
                  onLineClick?.(l);
                }}
                aria-label={`Comment on line ${lineNo(l)}`}
              >
                {code}
              </button>
            ) : (
              code
            )}
          </td>
        </tr>
        {commentRows(l, 2)}
      </Fragment>
    );
  };

  const splitSide = (
    cell: Cell | null,
    side: "left" | "right",
  ): { number: ReactNode; code: ReactNode; tint: string } => {
    if (!cell) return { number: null, code: null, tint: "bg-surface-2" };
    const l = cell.line;
    const tint = l.kind === "add" ? "bg-diff-add" : l.kind === "del" ? "bg-diff-del" : "";
    const n = side === "left" ? l.oldLine : l.newLine;
    const tone = l.kind === "add" ? "add" : l.kind === "del" ? "del" : "none";
    const code = <Code text={l.text} tokens={tokensFor(l)} emph={cell.emph} tone={tone} />;
    const selectable =
      !!onLineClick &&
      (side === "right" ? l.kind === "add" || l.kind === "context" : l.kind === "del");
    return {
      number: n,
      tint: l.kind === "meta" ? "text-muted" : tint,
      code: selectable ? (
        <button
          type="button"
          data-diff-line={lineNo(l) ?? undefined}
          className="block w-full cursor-pointer text-left break-all whitespace-pre-wrap hover:underline focus-visible:underline"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.currentTarget.focus({ preventScroll: true });
            onLineClick?.(l);
          }}
          aria-label={
            side === "left"
              ? `Comment on deleted line ${l.oldLine}`
              : `Comment on line ${l.newLine}`
          }
        >
          {code}
        </button>
      ) : (
        code
      ),
    };
  };

  const splitPair = (left: Cell | null, right: Cell | null, key: string) => {
    const a = splitSide(left, "left");
    const b = splitSide(right, "right");
    const numberCell = "select-none px-1.5 align-top text-right text-subtle tabular-nums";
    const codeCell = "px-2 align-top break-all whitespace-pre-wrap";
    const anchor = right && right.line.kind !== "meta" ? right.line : left?.line;
    const otherSide = anchor === right?.line ? left?.line : right?.line;
    return (
      <Fragment key={key}>
        <tr>
          <td className={cn(numberCell, a.tint)}>{a.number}</td>
          <td className={cn(codeCell, a.tint, "border-r border-border")}>{a.code}</td>
          <td className={cn(numberCell, b.tint)}>{b.number}</td>
          <td className={cn(codeCell, b.tint)}>{b.code}</td>
        </tr>
        {anchor && commentRows(anchor, 4, otherSide)}
      </Fragment>
    );
  };

  return (
    <section
      aria-label={`Diff of ${file.path}`}
      className="pifi-code min-w-0 overflow-hidden rounded-lg border border-border bg-surface"
    >
      {placement.outdated.length > 0 && (
        <div
          data-testid="outdated-comments"
          className="flex flex-col gap-2 border-b border-border bg-surface-2 p-2 font-sans"
        >
          <p className="text-xs font-medium text-muted">
            Outdated comments: their lines changed or are not shown here.
          </p>
          {placement.outdated.map((c) => (
            <div key={c.id} className="flex flex-col gap-1">
              {c.excerpt && (
                <p className="truncate font-mono text-xs text-subtle" title={c.excerpt}>
                  {c.side === "old" ? "−" : ""}
                  {c.line} {c.excerpt}
                </p>
              )}
              <CommentCard comment={c} onRemove={onRemoveComment} />
            </div>
          ))}
        </div>
      )}
      {layout === "split" ? (
        <table className="w-full table-fixed border-collapse font-mono text-xs leading-5">
          <colgroup>
            <col style={{ width: "3.5rem" }} />
            <col />
            <col style={{ width: "3.5rem" }} />
            <col />
          </colgroup>
          <tbody>
            {pairRows.map((r) =>
              r.t === "gap" ? (
                <Fragment key={r.key}>
                  {withExpanded(
                    r.gap,
                    (l) =>
                      splitPair({ line: l, emph: null }, { line: l, emph: null }, `x:${l.newLine}`),
                    4,
                  )}
                </Fragment>
              ) : (
                splitPair(r.left, r.right, r.key)
              ),
            )}
          </tbody>
        </table>
      ) : (
        <div className="max-w-full overflow-x-auto overscroll-x-contain">
          <table className="w-full border-collapse font-mono text-xs leading-5">
            <tbody>
              {lineRows.map((r) =>
                r.t === "gap" ? (
                  <Fragment key={r.key}>
                    {withExpanded(
                      r.gap,
                      (l) => unifiedLine({ line: l, emph: null }, `x:${l.newLine}`),
                      2,
                    )}
                  </Fragment>
                ) : (
                  unifiedLine(r.cell, r.key)
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
