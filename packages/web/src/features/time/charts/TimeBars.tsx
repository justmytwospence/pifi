import { type ReactNode, useState } from "react";
import { INK, Tip } from "../ui";
import { niceTicks, Sized } from "./Sized";

export interface Layer {
  key: string;
  color: string;
  values: number[];
}

/**
 * Bars over the buckets of a range. `layers` stack in one bar. With `highlight`, the bars turn
 * neutral and the highlighted share is drawn over them in color, from the baseline, so one group
 * can be read against the total.
 */
export function TimeBars({
  labels,
  every = 1,
  layers,
  highlight,
  format,
  hovered,
  onHover,
  tip,
  until,
  tap,
}: {
  labels: string[];
  every?: number;
  layers: Layer[];
  highlight?: Layer[] | null;
  format: (v: number) => string;
  /** The hovered bucket, shared with charts beside this one. */
  hovered: number | null;
  onHover: (i: number | null) => void;
  tip?: (i: number) => ReactNode;
  /** Buckets from this index on have not happened yet. */
  until?: number;
  /** Touch: a tap selects a bucket and it stays selected; there is no floating tip. */
  tap?: boolean;
}) {
  const [own, setOwn] = useState(false);
  return (
    <Sized>
      {(W, H) => {
        const L = 40;
        const B = 20;
        const T = 6;
        const plotH = H - T - B;
        const n = labels.length;
        const totals = labels.map((_, i) => layers.reduce((s, l) => s + (l.values[i] ?? 0), 0));
        const ticks = niceTicks(Math.max(...totals, 0), 3);
        const yMax = ticks[ticks.length - 1] || 1;
        const slot = (W - L - 4) / Math.max(1, n);
        const barW = Math.max(2, Math.min(56, slot * 0.7));
        const x = (i: number) => L + i * slot + (slot - barW) / 2;
        const at = (e: { clientX: number; currentTarget: HTMLElement }) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.floor((e.clientX - r.left - L) / slot);
          return i >= 0 && i < n ? i : null;
        };
        const stack = (ls: Layer[], i: number, neutral: boolean) => {
          let y = T + plotH;
          return ls.map((l) => {
            const v = l.values[i] ?? 0;
            if (v <= 0) return null;
            const h = (plotH * v) / yMax;
            y -= h;
            return (
              <rect
                key={l.key}
                x={x(i)}
                y={y}
                width={barW}
                height={Math.max(1, h - 0.5)}
                rx={Math.min(2, barW / 3)}
                fill={neutral ? INK.muted : l.color}
              />
            );
          });
        };
        return (
          <div
            className="relative h-full w-full"
            onPointerLeave={
              tap
                ? undefined
                : () => {
                    setOwn(false);
                    onHover(null);
                  }
            }
            onPointerMove={
              tap
                ? undefined
                : (e) => {
                    setOwn(true);
                    onHover(at(e));
                  }
            }
            onPointerUp={
              tap
                ? (e) => {
                    const i = at(e);
                    onHover(i === hovered ? null : i);
                  }
                : undefined
            }
          >
            <svg width={W} height={H} role="img" aria-label="Bars over time">
              {ticks.map((t) => {
                const y = T + plotH * (1 - t / yMax);
                return (
                  <g key={t}>
                    <line
                      x1={L}
                      x2={W}
                      y1={y}
                      y2={y}
                      className="stroke-border"
                      strokeDasharray={t === 0 ? undefined : "2 3"}
                    />
                    <text x={L - 6} y={y + 3} textAnchor="end" className="fill-subtle text-[10px]">
                      {format(t)}
                    </text>
                  </g>
                );
              })}
              {hovered !== null ? (
                <rect
                  x={L + hovered * slot}
                  y={T}
                  width={slot}
                  height={plotH}
                  className="fill-surface-2"
                />
              ) : null}
              {labels.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: buckets are positional and labels repeat
                <g key={i}>
                  {until !== undefined && i >= until ? null : stack(layers, i, !!highlight)}
                  {highlight && !(until !== undefined && i >= until)
                    ? stack(highlight, i, false)
                    : null}
                  {i % every === 0 ? (
                    <text
                      x={x(i) + barW / 2}
                      y={H - 5}
                      textAnchor="middle"
                      className="fill-subtle text-[10px]"
                    >
                      {l}
                    </text>
                  ) : null}
                </g>
              ))}
            </svg>
            {!tap && own && hovered !== null && tip ? (
              <Tip x={x(hovered) + barW} y={T + 4} flip={hovered > n * 0.6}>
                {tip(hovered)}
              </Tip>
            ) : null}
          </div>
        );
      }}
    </Sized>
  );
}
