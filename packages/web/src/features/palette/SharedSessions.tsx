import { Eye } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/ui/Button";
import { useFocusTrap, useScrollLock } from "../../components/ui/useFocusTrap";
import { useSyncStore } from "../../sync/store";
import { shortAgo } from "./parts";
import { SHARING_NOTE, usePalette } from "./registry";
import { SESSION_GROUPS, sessionResults } from "./sessionPreview";

const KIND = { project: "Project", session: "Session", host: "Host", branch: "Branch" } as const;

/**
 * A made-up name for one thing, the same every time so that a viewer can follow it. A plain hash
 * (cyrb53), not a secret: someone who already knows an id could work out its name.
 */
export function alias(kind: keyof typeof KIND, id: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const ch of `${kind}\0${id}`) {
    const c = ch.codePointAt(0)!;
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & b) + (a >>> 0);
  return `${KIND[kind]} ${n.toString(36).padStart(6, "0").slice(-6)}`;
}

/** The session list with every name masked, over the whole page, for a screenshot or a call. */
export function SharedSessions() {
  const sharing = usePalette((s) => s.sharing);
  const setSharing = usePalette((s) => s.setSharing);
  // Signing out takes the page away: the next sign-in starts with the ordinary one.
  useEffect(() => () => setSharing(false), [setSharing]);
  return sharing ? <Presentation /> : null;
}

/**
 * Only an allowlist reaches this page: made-up names, the kind of state, ages and counts. Never a
 * title, path, branch, preview or link, in text or in an attribute.
 */
function Presentation() {
  const setSharing = usePalette((s) => s.setSharing);
  const sessions = useSyncStore((s) => s.sessions);
  const projects = useSyncStore((s) => s.projects);
  const workspaces = useSyncStore((s) => s.workspaces);
  const hosts = useSyncStore((s) => s.hosts);
  const attention = useSyncStore((s) => s.attention);
  const interactions = useSyncStore((s) => s.interactions);
  const root = useRef<HTMLDivElement>(null);
  const exit = useCallback(() => setSharing(false), [setSharing]);
  useFocusTrap(root, true, exit);
  useScrollLock(true);
  // What is behind must not be reachable by a screen reader or a find on the page either.
  useEffect(() => {
    const others = [...document.body.children].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== root.current && !el.inert,
    );
    for (const el of others) el.inert = true;
    return () => {
      for (const el of others) el.inert = false;
    };
  }, []);

  const rows = useMemo(
    () =>
      sessionResults({ sessions, projects, workspaces, hosts, attention, interactions }, "").map(
        ({ id, session: s, group, since }) => {
          const ws = s.workspaceId ? workspaces[s.workspaceId] : undefined;
          const projectId = s.projectId ?? ws?.projectId ?? null;
          return {
            key: alias("session", id),
            group,
            since,
            places: [
              projectId && alias("project", projectId),
              ws?.branch && alias("branch", `${projectId}\0${ws.branch}`),
              alias("host", s.hostId),
            ].filter((p): p is string => !!p),
          };
        },
      ),
    [sessions, projects, workspaces, hosts, attention, interactions],
  );
  const now = Date.now();
  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label="Sessions with names hidden"
      tabIndex={-1}
      data-testid="shared-sessions"
      className="fixed inset-0 z-[80] flex flex-col bg-bg text-text outline-none safe-pt"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <h1 className="text-base font-semibold">Sessions</h1>
        <p className="min-w-0 flex-1 text-xs text-muted phone:order-last phone:basis-full">
          {SHARING_NOTE}
        </p>
        <Button
          size="sm"
          icon={<Eye className="size-4" />}
          onClick={exit}
          className="phone:ml-auto"
        >
          Show names
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
        <div className="mx-auto w-full max-w-3xl">
          {rows.length === 0 && <p className="py-8 text-sm text-muted">No open sessions.</p>}
          {SESSION_GROUPS.map(({ value, label }) => {
            const group = rows.filter((r) => r.group === value);
            if (group.length === 0) return null;
            return (
              <section key={value} aria-label={label}>
                <h2 className="pt-5 pb-2 text-sm font-medium text-muted">
                  {label} <span className="tabular-nums">({group.length})</span>
                </h2>
                <ul className="divide-y divide-border">
                  {group.map((r) => (
                    <li key={r.key} className="flex items-center gap-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{r.key}</span>
                        <span className="block text-xs text-muted">{r.places.join(" · ")}</span>
                      </span>
                      <span className="shrink-0 text-xs text-muted tabular-nums">
                        {shortAgo(r.since, now)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
