import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEMES } from "../src/app/themeRegistry";
import { SHIKI_THEME_LOADERS } from "../src/lib/highlight";

const css = readFileSync(new URL("../src/themes.css", import.meta.url), "utf8");
const TOKENS = [
  "bg",
  "surface",
  "surface-2",
  "surface-3",
  "text",
  "muted",
  "subtle",
  "accent",
  "accent-fg",
  "success",
  "warning",
  "danger",
  "danger-fg",
  "info",
];
const blocks = new Map<string, Record<string, string>>();
for (const m of css.matchAll(/^\[data-theme="([^"]+)"\] \{([^}]*)\}/gm)) {
  const vars: Record<string, string> = {};
  for (const v of m[2]!.matchAll(/--pifi-([a-z0-9-]+):\s*([^;]+);/g)) vars[v[1]!] = v[2]!.trim();
  expect(blocks.has(m[1]!)).toBe(false);
  blocks.set(m[1]!, vars);
}

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** sRGB mix of two hex colours: `p` is the share of `a`. */
const mix = (a: string, b: string, p: number) =>
  `#${[1, 3, 5]
    .map((i) => {
      const x = Number.parseInt(a.slice(i, i + 2), 16);
      const y = Number.parseInt(b.slice(i, i + 2), 16);
      return Math.round(x * p + y * (1 - p))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;

// Keep in step with --color-*-ink and --color-*-tint in styles.css.
const INK = 0.7;
const TINT = 0.08;
const base = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const pifi = new Map<string, Record<string, string>>();
for (const [id, re] of [
  ["pifi-light", /^:root,\n\[data-scheme="light"\] \{([^}]*)\}/m],
  ["pifi-dark", /^\[data-scheme="dark"\] \{([^}]*)\}/m],
] as const) {
  const vars: Record<string, string> = {};
  for (const v of base.match(re)![1]!.matchAll(/--pifi-([a-z0-9-]+):\s*(#[0-9a-f]{6});/g))
    vars[v[1]!] = v[2]!;
  pifi.set(id, vars);
}

const custom = THEMES.filter((t) => !t.id.startsWith("pifi-"));

describe("themes.css", () => {
  it("has one block per non-PiFi theme", () => {
    expect([...blocks.keys()].sort()).toEqual(custom.map((t) => t.id).sort());
  });
  for (const t of custom) {
    describe(t.id, () => {
      const v = blocks.get(t.id) ?? {};
      it("sets exactly the base tokens as hex", () => {
        expect(Object.keys(v).sort()).toEqual([...TOKENS].sort());
        for (const k of TOKENS) expect(v[k]).toMatch(/^#[0-9a-f]{6}$/);
      });
      it("meets WCAG AA", () => {
        for (const k of [
          "text",
          "muted",
          "subtle",
          "accent",
          "success",
          "warning",
          "danger",
          "info",
        ]) {
          for (const bg of ["bg", "surface", "surface-2"]) {
            expect(contrast(v[k]!, v[bg]!), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(contrast(v["accent-fg"]!, v.accent!)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(v["danger-fg"]!, v.danger!)).toBeGreaterThanOrEqual(4.5);
      });
    });
  }
});

describe("status pills", () => {
  const all = new Map([...blocks, ...pifi]);
  for (const [id, v] of all) {
    for (const tone of ["accent", "success", "warning", "danger", "info"]) {
      it(`${id} ${tone} ink on tint meets AA`, () => {
        expect(
          contrast(mix(v[tone]!, v.text!, INK), mix(v[tone]!, v.surface!, TINT)),
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe("registry", () => {
  it("gives dark themes a terminal palette and light themes none", () => {
    for (const t of THEMES) {
      if (t.scheme === "dark") {
        expect(t.terminal?.background).toBeTruthy();
        expect(t.terminal?.foreground).toBeTruthy();
      } else expect(t.terminal).toBeUndefined();
    }
  });
  it("only names syntax themes that can load", () => {
    for (const t of THEMES) expect(SHIKI_THEME_LOADERS).toHaveProperty(t.shiki);
  });
});
