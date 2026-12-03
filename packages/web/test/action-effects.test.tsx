// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UINodeRenderer } from "../src/components/intent/UINodeRenderer";

afterEach(cleanup);

describe("action effects", () => {
  const node = {
    t: "rows",
    rows: [
      {
        title: "task",
        actions: [
          { id: "show:1", label: "Output", openPanel: "bg-output" },
          { id: "plain", label: "Plain" },
        ],
      },
    ],
  } as const;

  it("an action with effects goes to onAction even where onRespond is also set", () => {
    const onAction = vi.fn();
    const onRespond = vi.fn();
    const { getByText } = render(
      <UINodeRenderer node={node as never} onAction={onAction} onRespond={onRespond} />,
    );
    fireEvent.click(getByText("Output"));
    expect(onAction).toHaveBeenCalledWith("show:1", { openPanel: "bg-output" });
    expect(onRespond).not.toHaveBeenCalled();
    fireEvent.click(getByText("Plain"));
    expect(onRespond).toHaveBeenCalledWith({ kind: "action", actionId: "plain" });
  });

  it("an action without effects reaches onAction with just its id", () => {
    const onAction = vi.fn();
    const { getByText } = render(<UINodeRenderer node={node as never} onAction={onAction} />);
    fireEvent.click(getByText("Plain"));
    expect(onAction).toHaveBeenCalledWith("plain");
  });
});
