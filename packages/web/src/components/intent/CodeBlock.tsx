import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { langFor, useHighlight } from "../../lib/highlight";
import { copyText } from "../ui/Copy";
import { OVERFLOW_FADE, scrollerProps, useOverflowEdges } from "../ui/HorizontalOverflow";

/**
 * Monospace block; long lines scroll horizontally inside the block, never the page. A `command`
 * wraps instead, after a prompt sign that is not part of what is copied.
 */
export function CodeBlock({
  text,
  lang,
  className,
  maxHeight,
  command = false,
  output = false,
}: {
  text: string;
  lang?: string;
  /** A shell command, scripts it embeds included. */
  command?: boolean;
  /** What a tool printed: JSON and search results are recognized. */
  output?: boolean;
  className?: string;
  /** CSS length; scrolls vertically past it. */
  maxHeight?: string;
}) {
  const [copied, setCopied] = useState(false);
  const lines = useHighlight(
    text,
    langFor(lang),
    command ? "command" : output ? "output" : "source",
  );
  const scroller = useRef<HTMLPreElement>(null);
  const overflows = useOverflowEdges(scroller);
  return (
    <div className={cn("pifi-code group relative min-w-0 rounded-md bg-surface-2", className)}>
      <div className="truncate px-3 pt-1.5 pr-12 font-mono text-xs text-subtle empty:hidden pointer-coarse:flex pointer-coarse:min-h-12 pointer-coarse:items-center pointer-coarse:pt-0 pointer-coarse:empty:flex">
        {lang}
      </div>
      <pre
        ref={scroller}
        {...scrollerProps(overflows, "Code")}
        className={cn(
          "max-w-full overflow-x-auto overscroll-x-contain px-3 py-2 text-xs leading-5 pointer-coarse:pt-0",
          command && "whitespace-pre-wrap [overflow-wrap:anywhere]",
          command && "pr-10",
          OVERFLOW_FADE,
        )}
        style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}
      >
        <code>
          {command && (
            <span aria-hidden className="text-subtle select-none">
              ${" "}
            </span>
          )}
          {lines
            ? lines.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
                <span key={i}>
                  {line.map((t, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
                    <span key={j} style={t.style as React.CSSProperties}>
                      {t.content}
                    </span>
                  ))}
                  {i < lines.length - 1 ? "\n" : ""}
                </span>
              ))
            : text}
        </code>
      </pre>
      <button
        type="button"
        aria-label={copied ? "Copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="tap absolute top-1 right-1 inline-flex size-7 items-center justify-center rounded border border-border bg-surface text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100"
        onClick={() => {
          void copyText(text, false).then((ok) => {
            if (!ok) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? (
          <Check aria-hidden className="size-3.5" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
      </button>
    </div>
  );
}
