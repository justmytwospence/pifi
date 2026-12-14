import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
};

describe("reading-text typography", () => {
  it("underlines links close enough to skip around descenders", () => {
    const link = rule(".pifi-prose a");
    expect(link).toContain("text-decoration-skip-ink: auto;");
    const offset = Number(/text-underline-offset:\s*([\d.]+)em;/.exec(link)?.[1]);
    // Chrome draws an underline at 0.2em below the descenders, where it never skips.
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(0.2);
  });
});
