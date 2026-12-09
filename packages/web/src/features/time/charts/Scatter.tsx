import { useState } from "react";
import { cn } from "../../../lib/cn";
import { Tip } from "../ui";
import { Sized } from "./Sized";

export interface Point {
  key: string;
  label: string;
  color: string;
  x: number;
  y: number;
}

const GUIDES = [1, 3, 10];

/**
 * Attention against agent-hours, one point per group, on square-root scales so small projects are
 * not crushed into the corner. The rays are lines of equal leverage.
 */
export function Scatter({
  points,
  hovered,
  selected,
  onHover,
  onPick,
  format,
  xLabel,
  yLabel,
  tip,
}: {
  points: Point[];
  hovered: string | null;
  selected: string | null;
  onHover: (key: string | null) => void;
  onPick: (key: string) => void;
  format: (v: number) => string;
  xLabel: string;
  yLabel: string;
  tip: (p: Point) => React.ReactNode;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <Sized>
      {(W, H) => {
        const L = 44;
        const B = 30;
        const T = 8;
        const R = 12;
        const xMax = Math.max(...points.map((p) => p.x), 1) * 1.08;
        const yMax = Math.max(...points.map((p) => p.y), 1) * 1.08;
        const X = (v: number) => L + (W - L - R) * Math.sqrt(Math.max(0, v) / xMax);
        const Y = (v: number) => T + (H - T - B) * (1 - Math.sqrt(Math.max(0, v) / yMax));
        const xt = [0.25, 1].map((f) => xMax * f * f);
        const yt = [0.25, 1].map((f) => yMax * f * f);
        const active = hovered ?? selected;
        // Name the biggest points outright; the rest are named on hover.
        const named = new Set(
          [...points]
            .sort((a, b) => b.y + b.x - (a.y + a.x))
            .slice(0, 5)
            .map((p) => p.key),
        );
        const hot = points.find((p) => p.key === hovered);
        return (
          <div className="relative h-full w-full">
            <svg width={W} height={H} role="img" aria-label={`${yLabel} against ${xLabel}`}>
              <line x1={L} x2={W - R} y1={H - B} y2={H - B} className="stroke-border" />
              <line x1={L} x2={L} y1={T} y2={H - B} className="stroke-border" />
              {GUIDES.map((k) => {
                // y = k x, clipped to the plot.
                const xe = Math.min(xMax, yMax / k);
                return (
                  <g key={k}>
                    <line
                      x1={X(0)}
                      y1={Y(0)}
                      x2={X(xe)}
                      y2={Y(xe * k)}
                      className="stroke-border-strong"
                      strokeDasharray="3 4"
                    />
                    <text
                      x={X(xe) - 4}
                      y={Y(xe * k) + 12}
                      textAnchor="end"
                      className="fill-subtle text-[10px]"
                    >
                      {k}×
                    </text>
                  </g>
                );
              })}
              {[...xt].map((v) => (
                <text
                  key={`x${v}`}
                  x={X(v)}
                  y={H - B + 13}
                  textAnchor="middle"
                  className="fill-subtle text-[10px]"
                >
                  {format(v)}
                </text>
              ))}
              {[...yt].map((v) => (
                <text
                  key={`y${v}`}
                  x={L - 6}
                  y={Y(v) + 3}
                  textAnchor="end"
                  className="fill-subtle text-[10px]"
                >
                  {format(v)}
                </text>
              ))}
              <text
                x={(L + W - R) / 2}
                y={H - 3}
                textAnchor="middle"
                className="fill-muted text-[10.5px]"
              >
                {xLabel}
              </text>
              <text
                x={11}
                y={(T + H - B) / 2}
                textAnchor="middle"
                transform={`rotate(-90 11 ${(T + H - B) / 2})`}
                className="fill-muted text-[10.5px]"
              >
                {yLabel}
              </text>
              {points.map((p) => {
                const on = active === p.key;
                return (
                  // biome-ignore lint/a11y/useSemanticElements: an SVG shape cannot be a button element
                  <g
                    key={p.key}
                    role="button"
                    tabIndex={0}
                    aria-label={p.label}
                    className={cn("cursor-pointer outline-none", active && !on && "opacity-30")}
                    onPointerEnter={() => {
                      onHover(p.key);
                      setAt({ x: X(p.x), y: Y(p.y) });
                    }}
                    onPointerLeave={() => onHover(null)}
                    onClick={() => onPick(p.key)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") onPick(p.key);
                    }}
                  >
                    <circle cx={X(p.x)} cy={Y(p.y)} r={12} fill="transparent" />
                    <circle
                      cx={X(p.x)}
                      cy={Y(p.y)}
                      r={on ? 6.5 : 5}
                      fill={p.color}
                      className="stroke-surface"
                      strokeWidth={1.5}
                    />
                    {on || named.has(p.key) ? (
                      <text
                        x={X(p.x) + 9}
                        y={Y(p.y) + 3.5}
                        className={cn(
                          "text-[10.5px]",
                          on ? "fill-text font-semibold" : "fill-muted",
                        )}
                      >
                        {p.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
            {hot && at ? (
              <Tip x={at.x + 4} y={at.y + 10} flip={at.x > W * 0.6}>
                {tip(hot)}
              </Tip>
            ) : null}
          </div>
        );
      }}
    </Sized>
  );
}
