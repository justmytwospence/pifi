// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { installTextAlign } from "../src/app/textAlign";
import { usePrefs } from "../src/prefs";

const root = () => document.documentElement.dataset.textAlign;

beforeEach(() => usePrefs.setState({ textAlign: "justify" }));

describe("installTextAlign", () => {
  it("justifies reading text by default", () => {
    usePrefs.setState(usePrefs.getInitialState());
    installTextAlign()();
    expect(root()).toBe("justify");
  });
  it("follows later changes and stops after dispose", () => {
    const dispose = installTextAlign();
    usePrefs.getState().set("textAlign", "start");
    expect(root()).toBe("start");
    dispose();
    usePrefs.getState().set("textAlign", "justify");
    expect(root()).toBe("start");
  });
});
