// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, installTheme } from "../src/app/theme";
import { resolveScheme, themeFor, toggledMode } from "../src/app/themeRegistry";
import { usePrefs } from "../src/prefs";

let dark = false;
const root = document.documentElement;
const got = () => [root.dataset.scheme, root.dataset.theme];

beforeEach(() => {
  dark = false;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return dark;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  usePrefs.setState({ themeMode: "system", lightTheme: "pifi-light", darkTheme: "pifi-dark" });
  delete root.dataset.scheme;
  delete root.dataset.theme;
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("registry", () => {
  it("resolves the scheme", () => {
    expect(resolveScheme("system", true)).toBe("dark");
    expect(resolveScheme("system", false)).toBe("light");
    expect(resolveScheme("light", true)).toBe("light");
    expect(resolveScheme("dark", false)).toBe("dark");
  });
  it("toggles to the other scheme, back to System when the device shows it", () => {
    expect(toggledMode("light", false)).toBe("dark");
    expect(toggledMode("dark", false)).toBe("system");
    expect(toggledMode("dark", true)).toBe("light");
    expect(toggledMode("light", true)).toBe("system");
  });
  it("falls back to the scheme's default", () => {
    expect(themeFor("solarized-light", "light").id).toBe("solarized-light");
    expect(themeFor("bogus", "light").id).toBe("pifi-light");
    expect(themeFor("nord", "light").id).toBe("pifi-light");
    expect(themeFor(null, "dark").id).toBe("pifi-dark");
  });
});

describe("installTheme", () => {
  it("defaults to PiFi and follows the system", () => {
    installTheme()();
    expect(got()).toEqual(["light", "pifi-light"]);
    dark = true;
    installTheme()();
    expect(got()).toEqual(["dark", "pifi-dark"]);
  });
  it("uses the chosen theme, and an explicit mode over the system", () => {
    usePrefs.setState({ lightTheme: "solarized-light" });
    installTheme()();
    expect(got()).toEqual(["light", "solarized-light"]);
    usePrefs.setState({ themeMode: "dark", darkTheme: "nord" });
    installTheme()();
    expect(got()).toEqual(["dark", "nord"]);
  });
  it("heals a stale id, applies later changes and stops after dispose", () => {
    usePrefs.setState({ lightTheme: "bogus" });
    const dispose = installTheme();
    expect(got()).toEqual(["light", "pifi-light"]);
    usePrefs.getState().set("lightTheme", "gruvbox-light");
    expect(root.dataset.theme).toBe("gruvbox-light");
    dispose();
    usePrefs.getState().set("lightTheme", "solarized-light");
    expect(root.dataset.theme).toBe("gruvbox-light");
  });
});

describe("index.html bootstrap", () => {
  const html = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
  const code = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  const cases: [string | null, boolean][] = [
    [null, false],
    [null, true],
    [JSON.stringify({ state: { themeMode: "dark", darkTheme: "nord" } }), false],
    [JSON.stringify({ state: { lightTheme: "solarized-light" } }), false],
    [JSON.stringify({ state: { themeMode: "light", lightTheme: "solarized-light" } }), true],
    ["{not json", true],
  ];
  it.each(cases)("matches applyTheme for %s (system dark %s)", (stored, systemDark) => {
    dark = systemDark;
    if (stored !== null) localStorage.setItem("pifi:prefs", stored);
    new Function(code)();
    const booted = got();
    let s: Record<string, string> = {};
    try {
      s = JSON.parse(stored ?? "{}").state ?? {};
    } catch {}
    const { scheme, theme } = applyTheme(
      root,
      (s.themeMode as "system") ?? "system",
      s.lightTheme ?? "pifi-light",
      s.darkTheme ?? "pifi-dark",
      systemDark,
    );
    expect(booted).toEqual([scheme, theme.id]);
  });
});
