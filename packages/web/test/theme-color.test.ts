import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const css = read("src/styles.css");
const html = read("index.html");
const vite = read("vite.config.ts");

const darkAt = css.indexOf("prefers-color-scheme: dark");
const bg = (from: number) => /--pifi-bg:\s*([^;]+);/.exec(css.slice(from))?.[1]?.trim();
const meta = (scheme: string) =>
  new RegExp(
    `name="theme-color" media="\\(prefers-color-scheme: ${scheme}\\)" content="([^"]+)"`,
  ).exec(html)?.[1];

/** iOS tints its bars from the page; the browser chrome colour must be the same canvas. */
describe("theme colour", () => {
  it("theme-color matches --pifi-bg in light", () => {
    expect(meta("light")).toBe(bg(0));
  });
  it("theme-color matches --pifi-bg in dark", () => {
    expect(meta("dark")).toBe(bg(darkAt));
  });
  it("the manifest uses the dark canvas", () => {
    expect(/theme_color: "([^"]+)"/.exec(vite)?.[1]).toBe(bg(darkAt));
    expect(/background_color: "([^"]+)"/.exec(vite)?.[1]).toBe(bg(darkAt));
  });
});
