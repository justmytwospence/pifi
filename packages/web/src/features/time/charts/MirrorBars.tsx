import { type ReactNode, useState } from "react";
import { INK, Tip } from "../ui";
import { niceTicks, Sized } from "./Sized";
import type { Layer } from "./TimeBars";

/**
 * Two series over the buckets of a range, back to back on one axis: `up` grows above the middle
 * line and `down` below it, each on its own scale. With a highlight, the bars turn neutral and
 * one group's share is drawn over them in color. `downCore` is drawn as a narrower bar inside the
 * lower one (agent wall-clock inside agent-hours). A click pins a bucket.
 */
export function MirrorBars({
  labels,
  every = 1,
  until,
  up,
  down,
  upHighlight,
  downHighlight,
  downCore,
  upName,
  downName,
  format,
  formatDown,
  hovered,
  onHover,
  pinned,
  onPin,
  tip,
}: {
  labels: string[];
  every?: number;
  /** Buckets from this index on have not happened yet. */
  until?: number;
  up: Layer[];
  down: Layer[];
  upHighlight?: Layer[] | null;
  downHighlight?: Layer[] | null;
  /** One layer drawn as a narrow bar from the middle line down, over the lower bars. */
  downCore?: Layer | null;
  upName: string;
  downName: string;
  format: (v: number) => string;
  /** Tick labels of the lower half; defaults to `format`. */
  formatDown?: (v: number) => string;
  hovered: number | null;
  onHover: (i: number | null) => void;
  pinned: number | null;
  onPin: (i: number | null) => void;
  tip?: (i: number) => ReactNode;
}) {
  const [own, setOwn] = useState(false);
  return (
    <Sized>
      {(W, H) => {
        const L = 48;
        const B = 18;
        const T = 4;
        const half = (H - T - B - 2) / 2;
        const mid = T + half + 1;
        const n = labels.length;
        const tot = (ls: Layer[]) =>
          labels.map((_, i) => ls.reduce((s, l) => s + (l.values[i] ?? 0), 0));
        // Fine steps keep each half's scale close to its own largest bar.
        const count = Math.max(2, Math.min(5, Math.floor(half / 26)));
        // A half with nothing in it gets no scale, rather than a made-up one.
        const ticksFor = (ls: Layer[]) => {
          const max = Math.max(...tot(ls), 0);
          return max > 0 ? niceTicks(max, count) : [0];
        };
        const upTicks = ticksFor(up);
        const downTicks = ticksFor(down);
        const upMax = upTicks[upTicks.length - 1] || 1;
        const downMax = downTicks[downTicks.length - 1] || 1;
        const slot = (W - L - 4) / Math.max(1, n);
        const barW = Math.max(2, Math.min(56, slot * 0.7));
        const x = (i: number) => L + i * slot + (slot - barW) / 2;
        const at = (e: { clientX: number; currentTarget: HTMLElement }) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.floor((e.clientX - r.left - L) / slot);
          return i >= 0 && i < n && !(until !== undefined && i >= until) ? i : null;
        };
        const stack = (ls: Layer[], i: number, dir: 1 | -1, max: number, neutral: boolean) => {
          let edge = mid;
          return ls.map((l) => {
            const v = l.values[i] ?? 0;
            if (v <= 0) return null;
            const h = Math.max(1, (half * v) / max - 0.5);
            const y = dir === 1 ? edge - h : edge;
            edge = dir === 1 ? edge - h : edge + h;
            return (
              <rect
                key={l.key}
                x={x(i)}
                y={y}
                width={barW}
                height={h}
                rx={Math.min(2, barW / 3)}
                fill={neutral ? INK.muted : l.color}
              />
            );
          });
        };
        const core = (i: number) => {
          const v = downCore?.values[i] ?? 0;
          if (!downCore || v <= 0) return null;
          const w = Math.max(2, barW * 0.42);
          return (
            <rect
              x={x(i) + (barW - w) / 2}
              y={mid}
              width={w}
              height={Math.max(1, (half * v) / downMax - 0.5)}
              rx={Math.min(1.5, w / 3)}
              fill={downCore.color}
            />
          );
        };
        const live = (i: number) => !(until !== undefined && i >= until);
        return (
          <div
            className="relative h-full w-full cursor-pointer"
            onPointerLeave={() => {
              setOwn(false);
              onHover(null);
            }}
            onPointerMove={(e) => {
              setOwn(true);
              onHover(at(e));
            }}
            onPointerUp={(e) => {
              if (e.button !== 0) return;
              const i = at(e);
              onPin(i === null || i === pinned ? null : i);
            }}
          >
            <svg width={W} height={H} role="img" aria-label={`${upName} and ${downName} over time`}>
              {pinned !== null ? (
                <rect
                  x={L + pinned * slot + 1}
                  y={T}
                  width={slot - 2}
                  height={half * 2 + 2}
                  rx={4}
                  className="fill-surface-2 stroke-border-strong"
                />
              ) : null}
              {hovered !== null && hovered !== pinned ? (
                <rect
                  x={L + hovered * slot}
                  y={T}
                  width={slot}
                  height={half * 2 + 2}
                  className="fill-surface-2"
                />
              ) : null}
              {upTicks.slice(1).map((t) => {
                const y = mid - (half * t) / upMax;
                return (
                  <g key={`u${t}`}>
                    <line
                      x1={L}
                      x2={W}
                      y1={y}
                      y2={y}
                      className="stroke-border"
                      strokeDasharray="2 3"
                    />
                    <text x={L - 6} y={y + 3} textAnchor="end" className="fill-subtle text-[10px]">
                      {format(t)}
                    </text>
                  </g>
                );
              })}
              {downTicks.slice(1).map((t) => {
                const y = mid + (half * t) / downMax;
                return (
                  <g key={`d${t}`}>
                    <line
                      x1={L}
                      x2={W}
                      y1={y}
                      y2={y}
                      className="stroke-border"
                      strokeDasharray="2 3"
                    />
                    <text x={L - 6} y={y + 3} textAnchor="end" className="fill-subtle text-[10px]">
                      {(formatDown ?? format)(t)}
                    </text>
                  </g>
                );
              })}
              {labels.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: buckets are positional and labels repeat
                <g key={i}>
                  {live(i) ? stack(up, i, 1, upMax, !!upHighlight) : null}
                  {live(i) && upHighlight ? stack(upHighlight, i, 1, upMax, false) : null}
                  {live(i) ? stack(down, i, -1, downMax, !!downHighlight) : null}
                  {live(i) && downHighlight ? stack(downHighlight, i, -1, downMax, false) : null}
                  {live(i) ? core(i) : null}
                  {i % every === 0 ? (
                    <text
                      x={x(i) + barW / 2}
                      y={H - 4}
                      textAnchor="middle"
                      className={
                        i === pinned
                          ? "fill-text text-[10px] font-semibold"
                          : "fill-subtle text-[10px]"
                      }
                    >
                      {l}
                    </text>
                  ) : null}
                </g>
              ))}
              <line x1={L} x2={W} y1={mid} y2={mid} className="stroke-border-strong" />
            </svg>
            {own && hovered !== null && tip ? (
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
