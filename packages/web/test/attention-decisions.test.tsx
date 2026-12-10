// @vitest-environment happy-dom
import type { AttentionItem, DecisionRequest, Session } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavBadge } from "../src/app/NavBadge";
import AttentionView from "../src/features/attention";
import { resetDecisions } from "../src/features/decisions/useDecisions";
import { useSyncStore } from "../src/sync/store";
import { attention, session } from "./fixtures";

const iso = "2026-11-02T10:00:00.000Z";

/** Any requester: where a request shows depends only on the session it concerns. */
function decision(id: string, patch: Partial<DecisionRequest> = {}): DecisionRequest {
  return {
    id,
    requester: { kind: "some_tool", id: `tool-${id}` },
    projectId: null,
    sessionId: null,
    title: `Decide ${id}`,
    body: `About ${id}`,
    evidence: [],
    choices: [
      { id: "continue", kind: "continue", label: "Go on", description: null },
      { id: "skip", kind: "skip", label: "Skip", description: null },
    ],
    state: "open",
    snoozedUntil: null,
    answer: null,
    delivery: { kind: "internal" },
    createdAt: iso,
    updatedAt: iso,
    ...patch,
  };
}

const fetcher = vi.fn<typeof fetch>();
let open: DecisionRequest[] = [];

function show(items: AttentionItem[], sessions: Session[], path = "/attention") {
  useSyncStore.setState({
    hydrated: true,
    attention: Object.fromEntries(items.map((a) => [a.id, a])),
    sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
  });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AttentionView />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  open = [];
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockImplementation(async (url, init) => {
    const u = String(url);
    if (u.includes("/api/session-families")) return Response.json({ waits: [], outcomes: [] });
    if (u.endsWith("/answer")) {
      const id = u.split("/").at(-2)!;
      const body = JSON.parse(String(init?.body)) as { choice: string };
      const d = open.find((x) => x.id === id)!;
      open = open.filter((x) => x.id !== id);
      return Response.json({
        ...d,
        state: "answered",
        answer: { choice: body.choice, kind: "continue", deviceId: "dev_1", at: iso },
      });
    }
    if (u.includes("/api/decisions")) return Response.json({ decisions: open });
    return Response.json({});
  });
});
afterEach(() => {
  cleanup();
  resetDecisions();
  vi.unstubAllGlobals();
  useSyncStore.setState({ attention: {}, sessions: {} });
});

const answers = () =>
  fetcher.mock.calls.filter(([url]) => String(url).endsWith("/answer")) as [string, RequestInit][];

describe("Attention page with decision requests", () => {
  it("shows a decision with the item of the session it concerns, once", async () => {
    open = [decision("dcn_item", { sessionId: "ses_kid" }), decision("dcn_free")];
    show(
      [
        attention("att_plain", { sessionId: "ses_solo", createdAt: "2026-11-02T09:00:00.000Z" }),
        attention("att_kid", { sessionId: "ses_kid", reason: "ready_for_review" }),
        attention("att_other", { sessionId: "ses_solo", reason: "ready_for_review" }),
      ],
      [
        session("ses_boss", { title: "Boss" }),
        session("ses_kid", {
          title: "Kid",
          startedBy: { kind: "session", sessionId: "ses_boss" },
        } as Partial<Session>),
        session("ses_solo", { title: "Solo" }),
      ],
    );
    // The loose request has its own group, after Needs input and before the other groups.
    const group = await screen.findByTestId("attention-group-decisions");
    expect(within(group).getByTestId("decision-dcn_free")).toBeTruthy();
    expect(within(group).queryByTestId("decision-dcn_item")).toBeNull();
    const sections = [...document.querySelectorAll("section[data-testid^='attention-group-']")].map(
      (s) => s.getAttribute("data-testid"),
    );
    expect(sections).toEqual([
      "attention-group-needs_input",
      "attention-group-decisions",
      "attention-group-ready_for_review",
    ]);

    // The other request sits with its session's item: marked on the row, listed first in its
    // group, and still named for the session that started it.
    const review = screen.getByTestId("attention-group-ready_for_review");
    const rows = within(review).getAllByTestId("attention-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByTestId("attention-decision").textContent).toBe("decision");
    expect(within(rows[1]!).queryByTestId("attention-decision")).toBeNull();
    expect(within(review).getByTestId("attention-starter").textContent).toContain("Boss");

    // Its choices show where the item opens, and nowhere else.
    expect(screen.queryByTestId("decision-dcn_item")).toBeNull();
    fireEvent.click(rows[0]!);
    const under = await screen.findByTestId("attention-item-decisions");
    expect(within(under).getByTestId("decision-dcn_item")).toBeTruthy();
    expect(screen.getAllByTestId("decision-dcn_item")).toHaveLength(1);

    // Answering it there posts the choice and the mark goes away.
    fireEvent.click(within(under).getByTestId("decision-choice-continue"));
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0]![0]).toContain("/api/decisions/dcn_item/answer");
    expect(JSON.parse(String(answers()[0]![1].body))).toEqual({ choice: "continue" });
    await waitFor(() => expect(screen.queryByTestId("attention-decision")).toBeNull());
    expect(screen.getByTestId("decision-dcn_free")).toBeTruthy();
  });

  it("opens the item a linked decision sits with", async () => {
    open = [decision("dcn_item", { sessionId: "ses_kid" })];
    show(
      [
        attention("att_first", { sessionId: "ses_solo" }),
        attention("att_kid", { sessionId: "ses_kid", reason: "failed" }),
      ],
      [session("ses_kid", { title: "Kid" }), session("ses_solo", { title: "Solo" })],
      "/attention?decision=dcn_item",
    );
    const under = await screen.findByTestId("attention-item-decisions");
    expect(within(under).getByTestId("decision-dcn_item")).toBeTruthy();
    expect(screen.queryByTestId("attention-group-decisions")).toBeNull();
  });

  it("lists a decision by itself when its session has no item, and is not empty then", async () => {
    open = [decision("dcn_gone", { sessionId: "ses_none" })];
    show([], []);
    const group = await screen.findByTestId("attention-group-decisions");
    expect(within(group).getByTestId("decision-dcn_gone")).toBeTruthy();
    expect(screen.queryByText("Nothing needs your attention")).toBeNull();
  });

  it("counts the same on the Open tab as on the nav badge", async () => {
    open = [decision("dcn_free"), decision("dcn_item", { sessionId: "ses_solo" })];
    show([attention("att_plain", { sessionId: "ses_solo" })], [session("ses_solo")]);
    render(
      <MemoryRouter>
        <NavBadge kind="attention" compact={false} />
      </MemoryRouter>,
    );
    await screen.findByTestId("attention-group-decisions");
    expect(screen.getByTitle("2 need attention")).toBeTruthy();
    const tab = screen.getByText("Open").closest("button");
    expect(tab?.textContent).toBe("Open2");
  });
});
