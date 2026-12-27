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

const asked = (id: string, revision = 1) =>
  interaction(id, {
    revision,
    presentation: {
      t: "form",
      formId: "f",
      fields: [{ kind: "text", name: "why", label: "Why?" }],
      submitLabel: "Send",
      cancelLabel: "Cancel",
    },
  });
const draft = (text: string) => ({
  form: { state: { why: { selected: [], otherChosen: false, otherText: "", text } }, step: 0 },
});

describe("keepDraft", () => {
  it("keeps one revision per request and drops empty drafts", () => {
    const drafts = new Map<string, InteractionDraft>();
    keepDraft(drafts, "i1:1", draft("a"));
    keepDraft(drafts, "i2:1", draft("b"));
    keepDraft(drafts, "i1:2", draft("c"));
    expect([...drafts.keys()].sort()).toEqual(["i1:2", "i2:1"]);
    keepDraft(drafts, "i2:1", {});
    expect(drafts.has("i2:1")).toBe(false);
    keepDraft(drafts, "i1:2", null);
    expect(drafts.size).toBe(0);
  });
});

describe("a reader keeps unsent answers", () => {
  const card = (i: ReturnType<typeof asked>, drafts: Map<string, InteractionDraft>) => (
    <MemoryRouter>
      <InteractionDraftsContext.Provider value={drafts}>
        <InteractionCard key={draftKeyOf(i)} interaction={i} />
      </InteractionDraftsContext.Provider>
    </MemoryRouter>
  );
  const why = () => screen.getByLabelText("Why?") as HTMLInputElement;

  it("restores what was typed when the request is shown again", () => {
    const drafts = new Map<string, InteractionDraft>();
    const view = render(card(asked("int_a"), drafts));
    fireEvent.change(why(), { target: { value: "use v2" } });
    view.rerender(card(asked("int_b"), drafts));
    expect(why().value).toBe("");
    view.rerender(card(asked("int_a"), drafts));
    expect(why().value).toBe("use v2");
  });

  it("starts empty on a new revision and drops the draft on resolution", () => {
    const drafts = new Map<string, InteractionDraft>();
    const view = render(card(asked("int_a"), drafts));
    fireEvent.change(why(), { target: { value: "x" } });
    view.rerender(card(asked("int_a", 2), drafts));
    expect(why().value).toBe("");
    expect([...drafts.keys()]).toEqual(["int_a:2"]);
    view.rerender(card({ ...asked("int_a", 2), state: "expired" }, drafts));
    expect(drafts.size).toBe(0);
  });
});
