// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IntentContext } from "../src/components/intent/context";
import { LogView } from "../src/components/intent/LogView";

describe("LogView", () => {
  it("shows the path where nothing can read it", () => {
    const { getByText } = render(<LogView path="/tmp/a.log" live />);
    expect(getByText("/tmp/a.log")).toBeTruthy();
  });

  it("shows the tail without terminal codes, and what is missing", async () => {
    const text = "\x1b[32mbuilt\x1b[0m\nready";
    const read = async () => ({ text, truncated: true, missing: false });
    const { findByTestId, getByText, unmount } = render(
      <IntentContext.Provider value={{ readLog: read }}>
        <LogView path="/tmp/a.log" live={false} />
      </IntentContext.Provider>,
    );
    const pre = await findByTestId("log-output");
    expect(pre.textContent).toBe("built\nready");
    expect(getByText("Showing the last 64 KB.")).toBeTruthy();
    unmount();

    const none = render(
      <IntentContext.Provider
        value={{ readLog: async () => ({ text: "", truncated: false, missing: true }) }}
      >
        <LogView path="/tmp/b.log" live={false} />
      </IntentContext.Provider>,
    );
    expect(await none.findByText("No output yet.")).toBeTruthy();
  });

  it("says why a read failed", async () => {
    const { findByText } = render(
      <IntentContext.Provider
        value={{
          readLog: async () => {
            throw new Error("No such adapter log");
          },
        }}
      >
        <LogView path="/tmp/a.log" live />
      </IntentContext.Provider>,
    );
    expect(await findByText("No such adapter log")).toBeTruthy();
  });
});
