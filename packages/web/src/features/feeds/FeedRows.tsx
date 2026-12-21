import { CircleDot } from "lucide-react";
import { Link } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { RUNTIME_STATUS, type StatusInfo } from "../../components/ui/StatusChip";
import { StatusGlyph } from "../../components/ui/StatusGlyph";
import { cn } from "../../lib/cn";
import { shortActivity } from "../code/sessionListPresentation";
import { type FeedRowView, type FeedSection, feedStatusText } from "./model";

/** A row's status as the glyph draws it: waiting on you reads as needs input, whatever runs. */
export function feedStatus(r: Pick<FeedRowView, "status" | "waiting">): StatusInfo {
  if ((r.waiting ?? 0) > 0) return { ...RUNTIME_STATUS.waiting_input, label: feedStatusText(r) };
  switch (r.status) {
    case "working":
      return RUNTIME_STATUS.running;
    case "failed":
      return RUNTIME_STATUS.failed;
    case "stopped":
      return RUNTIME_STATUS.stopped;
    case "unread":
      return { label: "Unread", icon: CircleDot, tone: "info", glyph: "review" };
    case "idle":
      return RUNTIME_STATUS.idle;
  }
}

/** One session another runtime owns: a link to PiFi's page for it, read-only (no menu, no swipe). */
export function FeedRow({ row, now = new Date() }: { row: FeedRowView; now?: Date }) {
  const status = feedStatus(row);
  const unknown = row.waiting === null && !(row.status === "failed");
  return (
    <li className="min-w-0">
      <Link
        to={row.path}
        state={BACK_STATE}
        data-testid="feed-row"
        data-keyboard-item
        className="flex min-h-[52px] min-w-0 items-start gap-3 rounded-lg px-2 py-[7px] outline-offset-[-2px] hover:bg-surface-2/70 pointer-fine:min-h-11 pointer-fine:py-1 phone:items-center"
      >
        <span className="flex h-5 shrink-0 items-center">
          <StatusGlyph status={status} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-callout leading-5 font-semibold pointer-fine:text-sm phone:text-subhead">
              {row.title}
            </span>
            <span className="shrink-0 text-xs text-subtle tabular-nums">
              {shortActivity(new Date(row.touchedAt).toISOString(), now)}
            </span>
          </span>
          <span
            className={cn(
              "mt-0.5 min-w-0 truncate text-xs leading-4",
              (row.waiting ?? 0) > 0 ? "text-warning" : "text-muted",
            )}
          >
            {feedStatusText(row)}
            {unknown ? " · requests unknown" : ""} · {row.label} on {row.hostName}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Sessions of other runtimes, a section per host and source, after PiFi's own. */
export function FeedSections({
  sections,
  className,
}: {
  sections: FeedSection[];
  className?: string;
}) {
  if (sections.length === 0) return null;
  const now = new Date();
  return (
    <div data-testid="feed-sections" className={cn("flex min-w-0 flex-col gap-2 pb-4", className)}>
      {sections.map((s) => (
        <section key={s.key} aria-label={`${s.label} on ${s.hostName}`} className="min-w-0">
          <h3 className="flex min-w-0 items-center gap-1.5 px-2 pt-2 pb-0.5 text-xs font-semibold text-muted">
            <span className="min-w-0 truncate">
              {s.label} · {s.hostName}
            </span>
            <span className="ml-auto shrink-0 font-normal text-subtle tabular-nums">
              {s.rows.length}
            </span>
          </h3>
          {s.partial && (
            <p data-testid="feed-partial" className="px-2 pb-1 text-xs text-subtle">
              Showing a partial list.
            </p>
          )}
          <ul className="flex min-w-0 flex-col gap-0.5">
            {s.rows.map((r) => (
              <FeedRow key={r.key} row={r} now={now} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
