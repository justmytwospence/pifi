import { SEARCH_QUERY_MAX, type WorkspaceSearchResult } from "@pifi/protocol";
import { CaseSensitive } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "../../components/ui/IconButton";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { isApiError } from "../../sync/api";
import { codeApi } from "./api";
import { iconFor } from "./fileMeta";
import { useKeptState } from "./viewState";

const DEBOUNCE_MS = 250;

/** A line with its matches emphasized; the ranges come from the host and stay inside `text`. */
function MatchedLine({ text, ranges }: { text: string; ranges: readonly [number, number][] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start < at || end <= start) continue;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="rounded-xs bg-accent-soft font-semibold text-accent">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

/**
 * Search what the workspace's files say, on its host as you type: literal text, tracked and new
 * files, none that git ignores. A result opens its file at the line.
 */
export function ContentSearch({
  sessionId,
  workspaceId,
  supported,
  onOpen,
  onUnsupported,
}: {
  sessionId: string;
  workspaceId: string;
  /** False when the host's agent is too old; null while that is not known. */
  supported: boolean | null;
  onOpen: (path: string, line: number, pin: boolean) => void;
  onUnsupported: () => void;
}) {
  const [{ query, caseSensitive }, setSearch] = useKeptState(sessionId, "contents", {
    query: "",
    caseSensitive: false,
  });
  const [state, setState] = useState<{
    key: string;
    result: WorkspaceSearchResult | null;
    error: unknown;
  } | null>(null);
  const [nonce, setNonce] = useState(0);
  const blank = query.trim() === "";
  const key = JSON.stringify([workspaceId, query, caseSensitive]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce retries
  useEffect(() => {
    if (blank || supported !== true) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      codeApi.search(workspaceId, { query, caseSensitive }, ac.signal).then(
        (result) => {
          // An answer that arrives after the query moved on is another query's.
          if (!ac.signal.aborted) setState({ key, result, error: null });
        },
        (error) => {
          if (!ac.signal.aborted) setState({ key, result: null, error });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [blank, supported, key, nonce]);

  const mine = state?.key === key ? state : null;
  const files = new Map<string, WorkspaceSearchResult["lines"]>();
  for (const l of mine?.result?.lines ?? []) {
    const list = files.get(l.path);
    if (list) list.push(l);
    else files.set(l.path, [l]);
  }
  const count = mine?.result?.lines.length ?? 0;
  const retry = () => {
    // The host may have been replaced by an older one, or updated since.
    if (isApiError(mine?.error, "unsupported_capability")) onUnsupported();
    setState(null);
    setNonce((n) => n + 1);
  };

  let body: React.ReactNode;
  if (supported === false)
    body = (
      <EmptyState
        title="Not available on this host"
        description="Searching contents needs a current host agent, connected over HTTPS."
        className="py-6"
      />
    );
  else if (blank) body = null;
  else if (!mine) body = <LoadingState label="Searching…" />;
  else if (mine.error)
    body = (
      <ErrorState
        compact
        title={
          isApiError(mine.error, "rate_limited")
            ? "This host is busy with other searches"
            : "Could not search"
        }
        error={mine.error}
        onRetry={retry}
      />
    );
  else if (count === 0)
    body = (
      <EmptyState
        title={mine.result?.truncated ? "Nothing found in time" : "No matches"}
        description={
          mine.result?.truncated ? "The search stopped before every file was read." : undefined
        }
        className="py-6"
      />
    );
  else
    body = (
      <>
        <p role="status" className="px-2 text-xs text-muted">
          {count} {count === 1 ? "line" : "lines"} in {files.size}{" "}
          {files.size === 1 ? "file" : "files"}
          {mine.result?.truncated ? ". There are more: narrow the search." : ""}
        </p>
        {[...files].map(([path, lines]) => {
          const Icon = iconFor(path.split("/").pop() ?? path);
          return (
            <section key={path} aria-label={path} className="min-w-0">
              <h3
                title={path}
                className="flex min-w-0 items-center gap-1.5 px-2 py-1 font-mono text-xs text-muted"
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 truncate">{path}</span>
              </h3>
              {lines.map((l) => (
                <button
                  key={l.line}
                  type="button"
                  data-keyboard-item
                  aria-label={`Line ${l.line}: ${l.text.trim()}`}
                  onClick={() => onOpen(path, l.line, false)}
                  onDoubleClick={() => onOpen(path, l.line, true)}
                  className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded px-2 text-left font-mono text-xs hover:bg-surface-2"
                >
                  <span className="w-10 shrink-0 text-right text-subtle tabular-nums">
                    {l.line}
                  </span>
                  <span className="min-w-0 flex-1 truncate whitespace-pre">
                    <MatchedLine text={l.text} ranges={l.ranges} />
                  </span>
                </button>
              ))}
            </section>
          );
        })}
      </>
    );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1">
        <TextInput
          type="search"
          aria-label="Search file contents"
          data-keyboard-search
          placeholder="Search file contents"
          maxLength={SEARCH_QUERY_MAX}
          value={query}
          disabled={supported === false}
          onChange={(e) => setSearch({ query: e.target.value, caseSensitive })}
          className="h-9 min-w-0 flex-1 rounded-lg border-transparent bg-surface"
        />
        <IconButton
          size="sm"
          label="Match case"
          aria-pressed={caseSensitive}
          className={cn(caseSensitive && "bg-accent-soft text-accent")}
          icon={<CaseSensitive className="size-4" />}
          onClick={() => setSearch({ query, caseSensitive: !caseSensitive })}
        />
      </div>
      {body}
    </div>
  );
}
