import type { ChangeMark } from "../../features/code/richDiff";
import { cn } from "../../lib/cn";
import { type Token, useHighlight } from "../../lib/highlight";

/** The most lines drawn one row each (with line numbers); longer files fall back to one block. */
const MAX_NUMBERED_LINES = 20_000;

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
 * `lineNumbers`, a sticky gutter numbers each line and `marks` shows where it changed.
 */
export function CodeView({
  text,
  lang,
  wrap,
  lineNumbers,
  marks,
  className,
}: {
  text: string;
  lang: string | null;
  wrap: boolean;
  lineNumbers?: boolean;
  marks?: Map<number, ChangeMark>;
  className?: string;
}) {
  const tokens = useHighlight(text, lang);
  const plain = text.split("\n");
  if (plain.length > 1 && plain[plain.length - 1] === "") plain.pop();
  if (lineNumbers && plain.length <= MAX_NUMBERED_LINES) {
    const digits = String(plain.length).length;
    return (
      <section
        aria-label="File contents"
        className={cn(
          "pifi-code min-w-0 overflow-auto overscroll-contain bg-surface py-2 font-mono text-xs leading-5",
          className,
        )}
      >
        <div className={wrap ? undefined : "w-max min-w-full"}>
          {plain.map((line, i) => {
            const mark = marks?.get(i + 1);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity
              <div key={i} className="flex min-h-5">
                <span
                  aria-hidden
                  data-line-number={i + 1}
                  style={{ width: `${digits + 3}ch` }}
                  className="sticky left-0 z-[1] shrink-0 select-none bg-surface pr-3 pl-2 text-right text-subtle tabular-nums"
                >
                  {i + 1}
                  {mark && <Mark mark={mark} />}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 pr-4",
                    wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre",
                  )}
                >
                  <Tokens line={line} tokens={tokens?.[i]} />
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
