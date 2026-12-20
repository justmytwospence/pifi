// The page's colours for the native app, which draws its own screens (Sessions, Attention, More)
// in them so they match the web screens around them (docs/native-bridge.md, `theme`).

export const PALETTE_KEYS = [
  "bg",
  "surface",
  "surface-2",
  "surface-3",
  "border",
  "border-strong",
  "text",
  "muted",
  "subtle",
  "accent",
  "accent-fg",
  "accent-soft",
  "success",
  "success-soft",
  "warning",
  "warning-soft",
  "danger",
  "danger-soft",
  "info",
  "info-soft",
  "overlay",
] as const;

const hex2 = (n: number) =>
  Math.round(Math.min(255, Math.max(0, n)))
    .toString(16)
    .padStart(2, "0");

/** A computed CSS colour (`rgb()`, `rgba()`, `color(srgb …)`) as `#rrggbbaa`, or null. */
export function toHex8(css: string): string | null {
  const v = css.trim();
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    v,
  );
  if (rgb) {
    const alpha =
      rgb[4] === undefined
        ? 1
        : rgb[4].endsWith("%")
          ? Number.parseFloat(rgb[4]) / 100
          : Number(rgb[4]);
    return `#${hex2(Number(rgb[1]))}${hex2(Number(rgb[2]))}${hex2(Number(rgb[3]))}${hex2(alpha * 255)}`;
  }
  const srgb =
    /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (srgb) {
    const alpha =
      srgb[4] === undefined
        ? 1
        : srgb[4].endsWith("%")
          ? Number.parseFloat(srgb[4]) / 100
          : Number(srgb[4]);
    return `#${hex2(Number(srgb[1]) * 255)}${hex2(Number(srgb[2]) * 255)}${hex2(Number(srgb[3]) * 255)}${hex2(alpha * 255)}`;
  }
  return null;
}

/** The theme in effect on `root`, one `#rrggbbaa` per key, or null when any cannot be read. */
export function readPalette(root: HTMLElement): Record<string, string> | null {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return null;
  const probe = document.createElement("span");
  probe.style.display = "none";
  root.append(probe);
  try {
    const out: Record<string, string> = {};
    for (const key of PALETTE_KEYS) {
      probe.style.color = `var(--pifi-${key})`;
      const hex = toHex8(getComputedStyle(probe).color);
      if (!hex) return null;
      out[key] = hex;
    }
    return out;
  } finally {
    probe.remove();
  }
}
