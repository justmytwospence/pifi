import { describe, expect, it } from "vitest";
import { migratePrefs, resolveDensity } from "../src/prefs";

describe("migratePrefs", () => {
  it("turns the fold switch into a level of tool activity", () => {
    expect(migratePrefs({ collapseWork: false, railExpanded: true }, 1)).toEqual({
      transcriptDetail: "detailed",
      railExpanded: true,
    });
    expect(migratePrefs({ collapseWork: true }, 1)).toEqual({ transcriptDetail: "normal" });
    expect(migratePrefs({ railExpanded: false }, 0)).toEqual({
      transcriptDetail: "normal",
      railExpanded: false,
    });
  });
  it("turns the Vim editing switch into follow, on or off", () => {
    expect(migratePrefs({ vimEditing: true }, 2)).toEqual({ vimEditing: "on" });
    expect(migratePrefs({ vimEditing: false }, 2)).toEqual({ vimEditing: "pi" });
    expect(migratePrefs({ collapseWork: true, vimEditing: true }, 1)).toEqual({
      transcriptDetail: "normal",
      vimEditing: "on",
    });
  });
  it("leaves current preferences alone", () => {
    const current = { transcriptDetail: "summary", collapseWork: false };
    expect(migratePrefs(current, 3)).toBe(current);
    expect(migratePrefs(current, 2)).toBe(current);
    expect(migratePrefs(null, 1)).toBeNull();
  });
});

describe("resolveDensity", () => {
  it("prefers the device's choice", () => {
    expect(resolveDensity("compact", true)).toBe("compact");
    expect(resolveDensity("comfortable", false)).toBe("comfortable");
  });
  it("defaults to Comfortable on touch and phones, Standard elsewhere", () => {
    expect(resolveDensity(null, true)).toBe("comfortable");
    expect(resolveDensity(null, false)).toBe("standard");
  });
});
