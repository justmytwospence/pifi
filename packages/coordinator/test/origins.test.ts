import { describe, expect, it } from "vitest";
import { isOriginPattern, matchesTrustedOrigin, originMatches } from "../src/origins.js";

describe("trusted origins", () => {
  it("matches exact origins only exactly", () => {
    expect(originMatches("https://a.example.com", "https://a.example.com")).toBe(true);
    expect(originMatches("https://a.example.com", "https://b.example.com")).toBe(false);
    expect(originMatches("https://a.example.com", "http://a.example.com")).toBe(false);
  });

  it("a single-label wildcard matches one label below the domain", () => {
    const p = "https://*.example.com";
    expect(originMatches(p, "https://dev.example.com")).toBe(true);
    expect(originMatches(p, "https://my-branch-2.example.com")).toBe(true);
  });

  it("a wildcard does not match the apex, two labels or another scheme", () => {
    const p = "https://*.example.com";
    expect(originMatches(p, "https://example.com")).toBe(false);
    expect(originMatches(p, "https://a.b.example.com")).toBe(false);
    expect(originMatches(p, "http://dev.example.com")).toBe(false);
    expect(originMatches(p, "https://evilexample.com")).toBe(false);
    expect(originMatches(p, "https://-x.example.com")).toBe(false);
    expect(originMatches(p, "https://dev.example.com.evil.test")).toBe(false);
  });

  it("rejects patterns with * anywhere but the whole first label", () => {
    for (const p of ["https://a.*.example.com", "https://*", "https://x*.example.com", "*"]) {
      expect(originMatches(p, "https://a.b.example.com")).toBe(false);
      expect(isOriginPattern(p)).toBe(false);
    }
  });

  it("validates patterns", () => {
    expect(isOriginPattern("https://app.example.com")).toBe(true);
    expect(isOriginPattern("http://localhost:7400")).toBe(true);
    expect(isOriginPattern("https://*.example.com")).toBe(true);
    expect(isOriginPattern("app.example.com")).toBe(false);
    expect(isOriginPattern("https://app.example.com/path")).toBe(false);
  });

  it("matchesTrustedOrigin handles a missing origin", () => {
    expect(matchesTrustedOrigin(["https://*.example.com"], undefined)).toBe(false);
    expect(
      matchesTrustedOrigin(["https://a.com", "https://*.example.com"], "https://x.example.com"),
    ).toBe(true);
  });
});
