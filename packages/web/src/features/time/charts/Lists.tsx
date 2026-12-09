import { type ReactNode, useRef } from "react";
import { cn } from "../../../lib/cn";
import { useFlip } from "../flip";
import { Dot, ProjectTile } from "../ui";

export interface Rank {
  key: string;
  label: string;
  color: string;
  value: number;
  note?: ReactNode;
}

/** Ranked horizontal bars with the value at the end of each: the plainest way to compare amounts. */
export function RankBars({
  rows,
  format,
  barColor,
  hovered,
  selected,
  onHover,
  onPick,
  empty,
  roomy,
}: {
  rows: Rank[];
  format: (v: number) => string;
  /** One color for every bar; without it each bar takes its row's color. */
  barColor?: string;
  hovered?: string | null;
  selected?: string | null;
  onHover?: (key: string | null) => void;
  onPick?: (key: string) => void;
  empty: string;
  /** Taller rows for touch. */
  roomy?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  useFlip(list, rows.map((r) => r.key).join("|"));
  const max = Math.max(...rows.map((r) => r.value), 0);
  if (rows.length === 0 || !(max > 0)) return <p className="py-2 text-xs text-subtle">{empty}</p>;
  const active = hovered ?? selected ?? null;
  return (
    <ul ref={list} className="flex flex-col">
      {rows.map((r) => {
        const body = (
          <>
            <span
              className={cn(
                "flex shrink-0 items-center gap-1.5 truncate text-left",
                roomy ? "w-32" : "w-36",
              )}
            >
              {r.key.startsWith("__") ? (
                <Dot color={r.color} />
              ) : (
                <ProjectTile id={r.key} name={r.label} />
              )}
              <span className="truncate">{r.label}</span>
            </span>
            <span className="relative h-3.5 min-w-0 flex-1">
              <span
                className="absolute inset-y-0 left-0 rounded-[3px]"
                style={{
                  width: `${Math.max(1, (r.value / max) * 100)}%`,
                  background: barColor ?? r.color,
                }}
              />
            </span>
            <span className="w-16 shrink-0 text-right tabular-nums">{format(r.value)}</span>
            {r.note !== undefined ? (
              <span
                className={cn(
                  "shrink-0 text-right text-subtle tabular-nums",
                  roomy ? "w-12" : "w-16",
                )}
              >
                {r.note}
              </span>
            ) : null}
          </>
        );
        const cls = cn(
          "flex w-full items-center gap-2 rounded-md px-1.5 transition-opacity",
          roomy ? "py-2.5 text-sm" : "py-1 text-[12.5px]",
          active && active !== r.key && "opacity-40",
          selected === r.key && "bg-surface-2",
        );
        return (
          <li
            key={r.key}
            data-flip={r.key}
            onPointerEnter={() => onHover?.(r.key)}
            onPointerLeave={() => onHover?.(null)}
          >
            {onPick ? (
              <button
                type="button"
                className={cn(cls, "hover:bg-surface-2")}
                onClick={() => onPick(r.key)}
              >
                {body}
              </button>
            ) : (
              <div className={cls}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A small histogram with the count above each bar. */
export function Histogram({
  labels,
  series,
}: {
  labels: string[];
  series: { key: string; label: string; color: string; values: number[] }[];
}) {
  const max = Math.max(...series.flatMap((s) => s.values), 1);
  return (
    <div className="flex h-full min-h-28 items-stretch gap-1.5">
      {labels.map((l, i) => (
        <div key={l} className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 items-end justify-center gap-0.5">
            {series.map((s) => {
              const v = s.values[i] ?? 0;
              return (
                <div
                  key={s.key}
                  className="flex h-full min-w-0 flex-1 flex-col justify-end"
                  title={`${l}: ${v} ${s.label}`}
                >
                  <span className="text-center text-[10px] text-subtle tabular-nums">
                    {v > 0 ? v : ""}
                  </span>
                  <span
                    className="rounded-t-[3px]"
                    style={{
                      height: `${v > 0 ? Math.max(2, (v / max) * 82) : 0}%`,
                      background: s.color,
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="border-t border-border pt-1 text-center text-[10px] text-subtle">{l}</div>
        </div>
      ))}
    </div>
  );
}
