import { Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../ui/Copy";
import { IconButton } from "../ui/IconButton";
import { useIntent } from "./context";

/** Terminal colour and cursor codes mean nothing in a web page. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape character is the point
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const POLL_MS = 1000;

interface Tail {
  text: string;
  truncated: boolean;
  missing: boolean;
}

/**
 * The tail of a log file on the host (`adapter.ui.v3`). It reads once, then once a second while
 * `live`, only while the page and the view are showing; it stays at the bottom unless the reader
 * scrolled up.
 */
export function LogView({ path, live }: { path: string; live: boolean }) {
  const { readLog } = useIntent();
  const [tail, setTail] = useState<Tail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pre = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    if (!readLog) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const showing = () =>
      document.visibilityState === "visible" && (pre.current?.offsetParent ?? null) !== null;
    const read = async (initial: boolean) => {
      if (stopped) return;
      if (initial || showing()) {
        try {
          const next = await readLog(path);
          if (stopped) return;
          setTail(next);
          setError(null);
        } catch (e) {
          if (stopped) return;
          setError(e instanceof Error ? e.message : "Could not read the log");
          return;
        }
      }
      if (live && !stopped) timer = setTimeout(() => void read(false), POLL_MS);
    };
    void read(true);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [readLog, path, live]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the text as it grows
  useEffect(() => {
    const el = pre.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [tail?.text]);

  if (!readLog) return <p className="font-mono text-xs break-all text-muted">{path}</p>;
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!tail) return <p className="text-xs text-muted">Loading output…</p>;
  if (tail.missing) return <p className="text-xs text-muted">No output yet.</p>;
  const text = tail.text.replace(ANSI, "");
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border">
      <div className="flex items-center gap-2 border-b border-border bg-surface px-2.5 py-1 text-xs text-muted">
        <span>Output</span>
        {live && (
          <span className="flex items-center gap-1.5">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
              <span className="relative inline-flex size-2 rounded-full bg-success" />
            </span>
            Live
          </span>
        )}
        {tail.truncated && <span>Last 64 KB</span>}
        <span className="flex-1" />
        <IconButton
          size="sm"
          label="Copy output"
          className="-my-1"
          icon={<Copy className="size-3.5" />}
          onClick={() => void copyText(text, "Copied")}
        />
      </div>
      <pre
        ref={pre}
        data-testid="log-output"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="max-h-[60vh] overflow-auto overscroll-contain bg-surface-2 p-2.5 font-mono text-xs leading-5 break-words whitespace-pre-wrap"
      >
        {text}
      </pre>
    </div>
  );
}
