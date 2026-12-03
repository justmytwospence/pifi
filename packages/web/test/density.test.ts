// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDensity } from "../src/app/density";
import { usePrefs } from "../src/prefs";

let matches = false;
const root = () => document.documentElement.dataset.density;

beforeEach(() => {
  matches = false;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return matches;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  usePrefs.setState({ density: null });
});
afterEach(() => vi.unstubAllGlobals());

describe("installDensity", () => {
  it("follows the device when unset", () => {
    installDensity()();
    expect(root()).toBe("standard");
    matches = true;
    installDensity()();
    expect(root()).toBe("comfortable");
  });
  it("follows later changes to the preference", () => {
    const dispose = installDensity();
    usePrefs.getState().set("density", "compact");
    expect(root()).toBe("compact");
    usePrefs.getState().set("density", null);
    expect(root()).toBe("standard");
    dispose();
  });
  it("stops updating after dispose", () => {
    const dispose = installDensity();
    dispose();
    usePrefs.getState().set("density", "comfortable");
    expect(root()).toBe("standard");
  });
});
