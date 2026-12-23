import { useEffect, useRef, useState } from "react";
import type { ChangeMark } from "../../features/code/richDiff";
import { cn } from "../../lib/cn";
import { type Token, useHighlight } from "../../lib/highlight";
import { Button } from "../ui/Button";

/** The most lines drawn one row each (with line numbers); longer files fall back to one block. */
export const MAX_NUMBERED_LINES = 20_000;
/** Lines shown on each side of the line asked for in a longer file. */
const CONTEXT_LINES = 200;

export interface CodeTarget {
  /** One-based; past the end means the last line. */
  line: number;
  n: number;
}

function Mark({ mark }: { mark: ChangeMark }) {
  if (mark === "del") {
    return (
      <span
        aria-hidden
        className="absolute right-0 -bottom-[3px] size-0 border-y-[3px] border-l-[5px] border-y-transparent border-l-danger"
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "absolute top-0 right-0 h-full w-[3px]",
        mark === "add" ? "bg-success" : "bg-info",
      )}
    />
  );
}

function Tokens({ line, tokens }: { line: string; tokens: Token[] | undefined }) {
  if (!tokens) return <>{line}</>;
  return (
    <>
      {tokens.map((t, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
        <span key={j} style={t.style as React.CSSProperties}>
          {t.content}
        </span>
      ))}
    </>
  );
}

/**
 * Flat, full-width source with syntax highlighting (when the language is known). With
 * `lineNumbers`, a sticky gutter numbers each line and `marks` shows where it changed. `target` is
 * a line to show in the middle, marked; the same line asked for again (a new `n`) is shown again.
 */
export function CodeView({
  text,
  lang,
  wrap,
  lineNumbers,
  marks,
  target,
  className,
}: {
  text: string;
  lang: string | null;
  wrap: boolean;
  lineNumbers?: boolean;
  marks?: Map<number, ChangeMark>;
  target?: CodeTarget | null;
  className?: string;
}) {
  const tokens = useHighlight(text, lang);
  const root = useRef<HTMLElement>(null);
  // The request whose surroundings were traded for the whole file.
  const [whole, setWhole] = useState<number | null>(null);
  const plain = text.split("\n");
  if (plain.length > 1 && plain[plain.length - 1] === "") plain.pop();
  const at = target ? Math.min(Math.max(1, target.line), plain.length) : null;
  const long = plain.length > MAX_NUMBERED_LINES;
  const excerpt = long && at !== null && whole !== target?.n;
  const from = excerpt ? Math.max(0, at - 1 - CONTEXT_LINES) : 0;
  const shown = excerpt ? plain.slice(from, at + CONTEXT_LINES) : plain;
  const n = target?.n;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request, and when its file changes
  useEffect(() => {
    if (at === null) return;
    root.current
      ?.querySelector<HTMLElement>(`[data-line="${at}"]`)
      ?.scrollIntoView?.({ block: "center", inline: "start" });
  }, [at, n, text, excerpt]);
  if (lineNumbers && (!long || excerpt)) {
    const digits = String(plain.length).length;
    return (
      <section
        ref={root}
        aria-label="File contents"
        className={cn(
          "pifi-code min-w-0 overflow-auto overscroll-contain bg-surface py-2 font-mono text-xs leading-5",
          className,
        )}
      >
        {excerpt && (
          <div className="sticky top-0 left-0 z-[2] flex items-center gap-3 bg-surface px-3 pb-2 font-sans text-muted">
            <span>
              Lines {from + 1} to {from + shown.length} of {plain.length}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setWhole(target?.n ?? null)}>
              Show whole file
            </Button>
          </div>
        )}
        <div className={wrap ? undefined : "w-max min-w-full"}>
          {shown.map((line, i) => {
            const number = from + i + 1;
            const mark = marks?.get(number);
            const hit = number === at;
            return (
              <div
                key={number}
                data-line={number}
                aria-current={hit ? "location" : undefined}
                className={cn("flex min-h-5", hit && "bg-accent-soft")}
              >
                <span
                  aria-hidden
                  data-line-number={number}
                  style={{ width: `${digits + 3}ch` }}
                  className={cn(
                    "sticky left-0 z-[1] shrink-0 select-none pr-3 pl-2 text-right tabular-nums",
                    hit ? "bg-accent-soft font-semibold text-accent" : "bg-surface text-subtle",
                  )}
                >
                  {number}
                  {mark && <Mark mark={mark} />}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 pr-4",
                    wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre",
                  )}
                >
                  <Tokens line={line} tokens={tokens?.[from + i]} />
                </span>
              </div>
            );
          })}
        </div>
      </section>
    );
  }
  return (
    <section
      aria-label="File contents"
      className={cn(
        "pifi-code min-w-0 overflow-auto overscroll-contain bg-surface-2 py-2 font-mono text-xs leading-5",
        className,
      )}
    >
      <pre
        className={cn(
          "px-3",
          wrap ? "break-all whitespace-pre-wrap" : "w-max min-w-full whitespace-pre",
        )}
      >
        <code>
          {plain.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity
            <span key={i}>
              <Tokens line={line} tokens={tokens?.[i]} />
              {i < plain.length - 1 ? "\n" : ""}
            </span>
          ))}
        </code>
      </pre>
    </section>
  );
}
