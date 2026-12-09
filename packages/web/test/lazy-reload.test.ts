import { createElement, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  claimChunkReload,
  lazyWithReload,
} from "../src/app/lazyWithReload";

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}

describe("claimChunkReload", () => {
  it("allows one reload per window", () => {
    const s = fakeStorage();
    expect(claimChunkReload(s, 100_000)).toBe(true);
    expect(s.m.get(CHUNK_RELOAD_KEY)).toBe("100000");
    expect(claimChunkReload(s, 100_000 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(claimChunkReload(s, 100_000 + CHUNK_RELOAD_WINDOW_MS)).toBe(true);
  });

  it("never reloads without storage", () => {
    expect(claimChunkReload(null, 1)).toBe(false);
  });
});

describe("lazyWithReload", () => {
  const page = () => createElement("p", null, "the page");

  it("renders a warmed view at once, without a Suspense fallback", async () => {
    let loads = 0;
    const View = lazyWithReload(async () => {
      loads++;
      return { default: page };
    });
    const html = () =>
      renderToStaticMarkup(createElement(Suspense, { fallback: "loading" }, createElement(View)));
    expect(html()).toContain("loading");
    await View.preload();
    await View.preload();
    expect(html()).toBe("<p>the page</p>");
    expect(loads).toBeLessThanOrEqual(2);
  });

  it("swallows a failed warm-up and lets a later one retry", async () => {
    let fail = true;
    const View = lazyWithReload(async () => {
      if (fail) throw new Error("gone");
      return { default: page };
    });
    await expect(View.preload()).resolves.toBeUndefined();
    fail = false;
    await View.preload();
    expect(renderToStaticMarkup(createElement(View))).toBe("<p>the page</p>");
  });
});
