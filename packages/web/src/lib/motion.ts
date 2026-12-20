/** The motion tokens of tokens.css, for code that animates from TypeScript. */
export interface Motion {
  /** Easing for things that move (pushes, sheets, swipes). */
  ease: string;
  /** Milliseconds for a pushed screen. */
  push: number;
  sheet: number;
  fast: number;
  reduced: boolean;
}

function ms(value: string, fallback: number): number {
  const v = value.trim();
  if (v.endsWith("ms")) return Number.parseFloat(v) || fallback;
  if (v.endsWith("s")) return (Number.parseFloat(v) || fallback / 1000) * 1000;
  return fallback;
}

export function motion(): Motion {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") {
    return {
      ease: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      push: 180,
      sheet: 220,
      fast: 160,
      reduced: false,
    };
  }
  const css = getComputedStyle(document.documentElement);
  return {
    ease: css.getPropertyValue("--pifi-ease-spatial").trim() || "cubic-bezier(0.2, 0.8, 0.2, 1)",
    push: ms(css.getPropertyValue("--pifi-dur-push"), 180),
    sheet: ms(css.getPropertyValue("--pifi-dur-sheet"), 220),
    fast: ms(css.getPropertyValue("--pifi-dur-fast"), 160),
    reduced: !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  };
}
