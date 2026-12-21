// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import {
  draftKeyOf,
  InteractionCard,
  type InteractionDraft,
  InteractionDraftsContext,
  keepDraft,
} from "../src/components/intent/InteractionCard";
import { interaction } from "./fixtures";

afterEach(cleanup);

const unsupported = (id: string, revision = 1) =>
  interaction(id, {
    revision,
    state: "unsupported",
    source: { kind: "unsupported_custom", method: "custom", piRequestIds: ["r1"] } as never,
    presentation: { t: "text", text: "A custom dialog." },
  });

describe("keepDraft", () => {
  it("keeps one revision per request and drops empty drafts", () => {
    const drafts = new Map<string, InteractionDraft>();
    keepDraft(drafts, "i1:1", { message: "a", composing: true });
    keepDraft(drafts, "i2:1", { message: "b", composing: true });
    keepDraft(drafts, "i1:2", { message: "c", composing: true });
    expect([...drafts.keys()].sort()).toEqual(["i1:2", "i2:1"]);
    keepDraft(drafts, "i2:1", { message: "", composing: false });
    expect(drafts.has("i2:1")).toBe(false);
    keepDraft(drafts, "i1:2", null);
    expect(drafts.size).toBe(0);
  });
});

describe("a reader keeps unsent messages", () => {
  const card = (i: ReturnType<typeof unsupported>, drafts: Map<string, InteractionDraft>) => (
    <MemoryRouter>
      <InteractionDraftsContext.Provider value={drafts}>
        <InteractionCard key={draftKeyOf(i)} interaction={i} />
      </InteractionDraftsContext.Provider>
    </MemoryRouter>
  );

  it("restores what was typed when the request is shown again", () => {
    const drafts = new Map<string, InteractionDraft>();
    const a = unsupported("int_a");
    const b = unsupported("int_b");
    const view = render(card(a, drafts));
    fireEvent.click(screen.getByRole("button", { name: "Send a message to Pi" }));
    fireEvent.change(screen.getByLabelText("Message for Pi"), { target: { value: "use v2" } });
    // Another request takes the reader, then this one comes back.
    view.rerender(card(b, drafts));
    expect(screen.queryByLabelText("Message for Pi")).toBeNull();
    view.rerender(card(a, drafts));
    expect((screen.getByLabelText("Message for Pi") as HTMLTextAreaElement).value).toBe("use v2");
  });

  it("drops it on Cancel and on a new revision", () => {
    const drafts = new Map<string, InteractionDraft>();
    const a = unsupported("int_a");
    const view = render(card(a, drafts));
    fireEvent.click(screen.getByRole("button", { name: "Send a message to Pi" }));
    fireEvent.change(screen.getByLabelText("Message for Pi"), { target: { value: "x" } });
    view.rerender(card(unsupported("int_a", 2), drafts));
    expect(screen.queryByLabelText("Message for Pi")).toBeNull();
    expect(drafts.size).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Send a message to Pi" }));
    fireEvent.change(screen.getByLabelText("Message for Pi"), { target: { value: "y" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(drafts.size).toBe(0);
  });

  it("keeps nothing without a reader", () => {
    render(
      <MemoryRouter>
        <InteractionCard interaction={unsupported("int_c")} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send a message to Pi" }));
    expect(screen.getByLabelText("Message for Pi")).toBeTruthy();
  });
});
