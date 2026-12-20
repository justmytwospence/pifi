import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const css = readFileSync(join(root, "src/tokens.css"), "utf8");
const phoneStart = css.indexOf("@media (width < 48rem) {\n  :root");
const wide = css.slice(css.indexOf(":root {"), phoneStart);
const phone = css.slice(phoneStart, css.indexOf("@theme inline"));

const VARS = [
  "large-title-size",
  "large-title-leading",
  "large-title-weight",
  "title-size",
  "title-leading",
  "title-weight",
  "headline-size",
  "headline-leading",
  "headline-weight",
  "body-size",
  "body-leading",
  "callout-size",
  "callout-leading",
  "subhead-size",
  "subhead-leading",
  "footnote-size",
  "footnote-leading",
  "caption-size",
  "caption-leading",
  "radius-control",
  "radius-field",
  "radius-row",
  "radius-card",
  "radius-menu",
  "radius-sheet",
  "control-sm",
  "control",
  "control-lg",
  "nav-height",
  "screen-margin",
  "title-margin",
  "ease-spatial",
  "ease-effects",
  "dur-push",
  "dur-sheet",
  "dur-fast",
  "glass",
  "glass-edge",
].map((v) => `--pifi-${v}:`);

describe("design tokens", () => {
  it("defines every token for wide layouts and for phones", () => {
    for (const v of VARS) {
      expect(wide, v).toContain(v);
      expect(phone, v).toContain(v);
    }
  });
  it("scales the legacy ramp on phones only", () => {
    for (const v of ["--text-xs:", "--text-sm:", "--text-base:", "--radius-md:", "--radius-lg:"]) {
      expect(phone).toContain(v);
      expect(wide).not.toContain(v);
    }
  });
});

/** Files whose one-off pixel font sizes have no type role yet (charts draw at fixed sizes). */
const ALLOW = [/^src\/features\/time\//, /^src\/components\/ui\/ProjectAvatar\.tsx$/];
/** Remaining one-off sizes, to be moved onto type roles; do not add to this list. */
const KNOWN = new Set<string>([]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("type roles", () => {
  it("no new pixel font sizes outside the allowlist", () => {
    const offenders = files(join(root, "src"))
      .map((p) => relative(root, p))
      .filter((p) => !ALLOW.some((r) => r.test(p)) && !KNOWN.has(p))
      .filter((p) => /\btext-\[\d/.test(readFileSync(join(root, p), "utf8")));
    expect(offenders).toEqual([]);
  });
});
