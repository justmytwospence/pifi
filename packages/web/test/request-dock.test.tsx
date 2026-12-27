// @vitest-environment happy-dom
import type { Interaction, UINode } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answeredHere,
  InteractionCard,
  lostHere,
  splitFormPresentation,
} from "../src/components/intent/InteractionCard";
import { dockDrafts, useDockStore, useRequestDock } from "../src/features/code/dockState";
import { RequestDock } from "../src/features/code/RequestDock";
import { TimelineRow } from "../src/features/code/TranscriptItems";
import { apiPost } from "../src/sync/api";
import { useSyncStore } from "../src/sync/store";
import { interaction } from "./fixtures";

vi.mock("../src/sync/api", async (original) => ({
  ...(await original<typeof import("../src/sync/api")>()),
  apiPost: vi.fn(),
}));

const options = ["Apple", "Pear"].map((v) => ({ value: v, label: v }));
const select = (name: string, label: string) => ({ kind: "select" as const, name, label, options });
const form = (fields: ReturnType<typeof select>[]): UINode => ({
  t: "form",
  formId: "f",
  fields,
  submitLabel: "Send answer",
  cancelLabel: "Cancel",
});
const plan: UINode = {
  t: "section",
  children: [
    { t: "markdown", text: `# Ship it\n\n${"Plan body sentence. ".repeat(40)}` },
    {
      t: "actions",
      actions: [
        { id: "yes", label: "Approve the plan" },
        { id: "no", label: "Keep planning" },
      ],
    },
  ],
};
const ask = (id: string, patch: Partial<Interaction> = {}) =>
  interaction(id, {
    title: `Request ${id}`,
    presentation: form([select("q", "Pick a fruit")]),
    createdAt: `2026-11-01T10:00:0${id.slice(-1)}.000Z`,
    ...patch,
  });
const closed = (i: Interaction, summary: string): Interaction => ({
  ...i,
  revision: i.revision + 1,
  state: "resolved",
  resolution: { by: "terminal", summary, at: "2026-11-01T10:05:00.000Z" },
});

const put = (...items: Interaction[]) =>
  act(() => {
    for (const i of items) useSyncStore.getState().upsertInteraction(i);
  });

function Session({ focus = null }: { focus?: string | null }) {
  const dock = useRequestDock("ses_1", focus);
  return (
    <>
      <RequestDock dock={dock} readOnlyReason={null} mobile />
      <output data-testid="layout">{`${dock.expanded}/${dock.full}`}</output>
      {!dock.expanded && <textarea aria-label="Composer" data-keyboard-composer />}
    </>
  );
}
const open = (focus: string | null = null) =>
  render(
    <MemoryRouter>
      <Session focus={focus} />
    </MemoryRouter>,
  );
const layout = () => screen.getByTestId("layout").textContent;
const shownId = () => screen.queryByTestId("interaction-card")?.dataset.interactionId ?? null;

beforeEach(() => {
  useSyncStore.setState({ interactions: {}, synced: true });
  useDockStore.setState({ bySession: {} });
  dockDrafts.clear();
  answeredHere.clear();
  lostHere.clear();
  vi.mocked(apiPost).mockReset();
});
afterEach(cleanup);

describe("request dock", () => {
  it("stands in for the composer with one card, and minimizes to a Respond strip", () => {
    open();
    expect(screen.queryByTestId("request-dock")).toBeNull();
    put(ask("int_1"), ask("int_2"));
    expect(layout()).toBe("true/false");
    expect(screen.getAllByTestId("interaction-card")).toHaveLength(1);
    expect(screen.getByText("1 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    expect(layout()).toBe("false/false");
    expect(screen.queryByTestId("interaction-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Respond" }));
    expect(shownId()).toBe("int_1");
    expect(layout()).toBe("true/false");
  });

  it("opens again for a new request, unless the composer is being written in", () => {
    put(ask("int_1"));
    open();
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    put(ask("int_2"));
    expect(layout()).toBe("true/false");
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    const composer = screen.getByLabelText("Composer") as HTMLTextAreaElement;
    composer.value = "half a thought";
    composer.focus();
    put(ask("int_3"));
    expect(layout()).toBe("false/false");
    expect(document.activeElement).toBe(composer);
  });

  it("takes the whole pane for a plan", () => {
    put(ask("int_1", { presentation: plan }));
    open();
    expect(layout()).toBe("true/true");
    expect(screen.getByTestId("document-interaction")).toBeTruthy();
    expect(screen.getByRole("button", { name: "View conversation" })).toBeTruthy();
  });

  it.each([
    ["a plan", { presentation: plan }],
    ["a form that asks for the full reader", { display: "full" as const }],
  ])("collapses %s to a strip and gives it the whole pane again", (_name, patch) => {
    put(ask("int_1", patch));
    const view = open();
    const state = () => screen.getByTestId("request-dock").dataset.state;
    expect(state()).toBe("full");
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    expect(state()).toBe("minimized");
    expect(layout()).toBe("false/false");
    // Turning a phone mounts the session again: what was put away stays put away.
    view.unmount();
    open();
    expect(state()).toBe("minimized");
    fireEvent.click(screen.getByRole("button", { name: "Respond" }));
    expect(state()).toBe("full");
    expect(layout()).toBe("true/true");
  });

  it("keeps what was entered across minimizing and leaving", () => {
    put(ask("int_1"));
    const view = open();
    fireEvent.click(screen.getByRole("radio", { name: "Pear" }));
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    view.unmount();
    open();
    fireEvent.click(screen.getByRole("button", { name: "Respond" }));
    expect((screen.getByRole("radio", { name: "Pear" }) as HTMLInputElement).checked).toBe(true);
  });

  it("says a linked request is gone instead of choosing another", () => {
    put(ask("int_2"));
    open("int_9");
    expect(screen.getByText("This request is no longer waiting")).toBeTruthy();
    expect(shownId()).toBeNull();
    expect(layout()).toBe("false/false");
    fireEvent.click(screen.getByRole("button", { name: "View current request" }));
    expect(shownId()).toBe("int_2");
  });

  it("waits for the server's list before calling a link stale, then targets it once", () => {
    useSyncStore.setState({ synced: false });
    open("int_2");
    expect(screen.queryByTestId("request-dock")).toBeNull();
    put(ask("int_1"));
    expect(screen.queryByTestId("request-dock")).toBeNull();
    put(ask("int_2"));
    act(() => useSyncStore.setState({ synced: true }));
    expect(shownId()).toBe("int_2");
    // The reader's later choice is not overridden by the same link.
    fireEvent.click(screen.getByText("2 of 2"));
    fireEvent.click(screen.getByRole("menuitem", { name: "1. Request int_1" }));
    expect(shownId()).toBe("int_1");
  });

  it("does not move on to a successor when the shown request closes elsewhere", () => {
    put(ask("int_1"), ask("int_2"));
    open();
    expect(dockDrafts.has("int_1:1")).toBe(true);
    put(closed(ask("int_1"), "Apple"));
    expect(dockDrafts.has("int_1:1")).toBe(false);
    expect(screen.getByText("This request is no longer waiting")).toBeTruthy();
    expect(screen.getByText(/Request int_1 · Apple · by the terminal/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByRole("button", { name: "Respond" })).toBeTruthy();
  });

  it("moves on after this device's answer", async () => {
    put(ask("int_1"), ask("int_2"));
    vi.mocked(apiPost).mockImplementation(async () => ({
      status: "ok",
      interaction: closed(ask("int_1"), "Apple"),
    }));
    open("int_1");
    fireEvent.click(screen.getByRole("radio", { name: "Apple" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(shownId()).toBe("int_2"));
    expect(screen.queryByText("This request is no longer waiting")).toBeNull();
    expect(dockDrafts.has("int_1:1")).toBe(false);
  });

  it("locks while sending and keeps the draft after a transient failure", async () => {
    put(ask("int_1"));
    let fail = () => {};
    vi.mocked(apiPost).mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    );
    open();
    fireEvent.click(screen.getByRole("radio", { name: "Apple" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    fireEvent.click(screen.getByRole("button", { name: "View conversation" }));
    fireEvent.click(screen.getByRole("button", { name: "Respond" }));
    expect((screen.getByRole("radio", { name: "Apple" }) as HTMLInputElement).disabled).toBe(true);
    await act(async () => fail());
    expect((screen.getByRole("radio", { name: "Apple" }) as HTMLInputElement).checked).toBe(true);
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
});

describe("a plan the way pi-plan-mode sends it", () => {
  const body = `# Ship it\n\n${"Plan body sentence. ".repeat(40)}`;
  const field = (name: string, values: string[], over = {}) => ({
    kind: "select" as const,
    name,
    label: name,
    options: values.map((v) => ({ value: v, label: v })),
    ...over,
  });
  const review: UINode = {
    t: "section",
    children: [
      { t: "markdown", text: "## Changes\n\n- smaller" },
      { t: "markdown", text: body },
      {
        t: "form",
        formId: "plan-approval",
        fields: [
          field("Model", ["big", "small"], { initial: "big" }),
          field("Effort", ["low", "xhigh"], {
            initial: "low",
            showIf: { field: "Model", values: ["big"] },
          }),
          field("Action", ["implement", "keep"]),
          {
            kind: "text",
            name: "feedback",
            label: "What should change?",
            showIf: { field: "Action", values: ["keep"] },
          },
        ],
        submitLabel: "Submit",
        cancelLabel: "Keep planning",
      },
    ],
  };
  // A request of its own per test: one still being sent stays locked.
  const ready = (id: string) => {
    put(ask(id, { kind: "plan", display: "full", presentation: review }));
    open();
  };
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));

  it("splits the document from its form, and only when nothing before it answers", () => {
    const split = splitFormPresentation(review)!;
    expect(split.form.formId).toBe("plan-approval");
    expect(split.body).toMatchObject({
      t: "section",
      children: [{ t: "markdown" }, { text: body }],
    });
    expect(splitFormPresentation(split.form)).toEqual({ body: null, form: split.form });
    expect(splitFormPresentation(plan)).toBeNull();
    const two: UINode = { t: "section", children: [plan, split.form] };
    expect(splitFormPresentation(two)).toBeNull();
  });

  it("keeps the plan and the buttons outside the question's own scroller", () => {
    ready("int_1");
    const viewport = screen.getByTestId("form-viewport");
    expect(screen.getByTestId("request-body").textContent).toContain("smaller");
    expect(viewport.contains(screen.getByRole("radio", { name: "big" }))).toBe(true);
    expect(viewport.contains(screen.getByRole("button", { name: "Next" }))).toBe(false);
    // The hidden inputs are positioned in their own cards: focusing one moves no pane.
    for (const input of viewport.querySelectorAll("input"))
      expect(input.closest("label")!.className).toMatch(/(^| )relative( |$)/);
  });

  it("sends nothing until Submit, not even going back and forward past a chosen answer", async () => {
    vi.mocked(apiPost).mockImplementation(() => new Promise(() => {}));
    ready("int_2");
    press("Next");
    pick("xhigh");
    press("Next");
    press("Submit");
    expect(screen.getByRole("alert").textContent).toContain("Complete");
    pick("implement");
    press("Back");
    expect(document.activeElement?.textContent).toBe("Effort");
    const next = screen.getByRole("button", { name: "Next" });
    fireEvent.click(next);
    // Another button, not the same one turned into Submit under the pointer.
    expect(next.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe("Action");
    fireEvent.keyDown(document.body, { key: "2" });
    expect(apiPost).not.toHaveBeenCalled();
    press("Submit");
    press("Submit");
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiPost).mock.calls[0]![1]).toEqual({
      revision: 1,
      response: { kind: "form", values: { Model: "big", Effort: "xhigh", Action: "implement" } },
    });
    expect(screen.getAllByText(/^Sending answer/)).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("adds the question an answer calls for, and stays on the one that is read", () => {
    ready("int_3");
    pick("small");
    press("Next");
    expect(screen.getByRole("radio", { name: "implement" })).toBeTruthy();
    pick("keep");
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    press("Next");
    expect(screen.getByLabelText("What should change?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
  });
});

describe("cards", () => {
  const card = (i: Interaction, readOnly: string | null = null) =>
    renderToStaticMarkup(<InteractionCard mode="dock" interaction={i} readOnlyReason={readOnly} />);

  it("steps through a form with several questions", () => {
    const html = card(
      ask("int_1", { presentation: form([select("a", "First"), select("b", "Second")]) }),
    );
    expect(html).toContain('aria-label="Questions"');
    expect(html).toContain("Question 2 of 2: Second");
    expect(html.split("<fieldset").length - 1).toBe(1);
  });

  it("says why a plan cannot be answered instead of offering its answers", () => {
    const html = card(ask("int_1", { presentation: plan }), "Host mac is offline.");
    expect(html).toContain("Plan body sentence.");
    expect(html).toContain("Host mac is offline.");
    expect(html).not.toContain("Approve the plan");
  });

  it("gives a device sign-in one view and one Cancel", () => {
    const html = card({
      ...ask("int_1", {
        presentation: { t: "actions", actions: [{ id: "cancel", label: "Cancel sign-in" }] },
      }),
      devicePrompt: true,
    } as Interaction);
    expect(html).toContain("Waiting for the sign-in code");
    expect(html).not.toContain("Cancel sign-in");
    expect(html.split(">Cancel<").length - 1).toBe(1);
  });

  it("reports a terminal-only dialog without offering an answer", () => {
    const html = card(
      ask("int_1", {
        state: "unsupported",
        source: { kind: "unsupported_custom", title: null },
        presentation: {
          t: "section",
          children: [
            { t: "text", text: "Answer this in the terminal." },
            { t: "actions", actions: [{ id: "abort", label: "Stop the run" }] },
          ],
        },
      }),
    );
    expect(html).toContain("Answer this in the terminal.");
    expect(html).not.toContain("<button");
  });
});

describe("requests in the transcript", () => {
  const row = (i: Interaction) =>
    renderToStaticMarkup(
      <TimelineRow
        entry={{ type: "interaction", key: `interaction:${i.id}`, interaction: i }}
        sessionId="ses_1"
        interactionReadOnly={null}
        highlightInteractionId={null}
      />,
    );

  it("points a waiting request at the dock without drawing it twice", () => {
    const html = row(ask("int_1", { presentation: plan }));
    expect(html).toContain('data-testid="interaction-link"');
    expect(html).toContain("Request int_1");
    expect(html).not.toContain("Plan body sentence.");
    expect(html).not.toContain("Approve the plan");
  });

  it("shows the outcome and who answered", () => {
    const html = row(closed(ask("int_1"), "Apple"));
    expect(html).toContain('data-testid="interaction-outcome"');
    expect(html).toContain("Apple");
    expect(html).toContain("by the terminal");
    expect(row(ask("int_1", { state: "expired" }))).toContain("expired");
  });
});
