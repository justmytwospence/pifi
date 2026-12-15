// @vitest-environment happy-dom
import type {
  AssessmentReview,
  AttentionItem,
  AutomationItem,
  DecisionRequest,
  Session,
  Task,
} from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavBadge } from "../src/app/NavBadge";
import AttentionView from "../src/features/attention";
import { resetDecisions } from "../src/features/decisions/useDecisions";
import { useSyncStore } from "../src/sync/store";
import { assessment, attention, automationItem, session, task } from "./fixtures";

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
let automationItems: Record<string, AutomationItem[]> = {};
let assessments: Record<string, AssessmentReview> = {};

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
  automationItems = {};
  assessments = {};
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
    const items = u.match(/\/api\/automations\/([^/]+)\/items/);
    if (items) return Response.json(automationItems[items[1]!] ?? []);
    const one = u.match(/\/api\/automations\/items\/([^/]+)\/assessment/);
    if (one) return Response.json({ assessment: assessments[one[1]!] ?? null });
    return Response.json({});
  });
});
afterEach(() => {
  cleanup();
  resetDecisions();
  vi.unstubAllGlobals();
  useSyncStore.setState({ attention: {}, sessions: {}, tasks: {} });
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

describe("Attention page with assessed plans", () => {
  const fromAutomation = (id: string, itemId: string, sessionId: string): Task =>
    task(id, {
      origin: {
        kind: "automation",
        automationId: "aut_1",
        occurrenceId: "occ_1",
        routine: false,
        itemId,
      },
      state: "review",
      sessionId,
      currentRunId: `run_${id}`,
    });
  const assessed = (id: string, taskId: string, sessionId: string, patch = {}) =>
    automationItem(id, { stage: "assess", taskId, sessionId, ...patch });

  function scene() {
    automationItems.aut_1 = [
      assessed("wki_1", "tsk_a", "ses_a", { state: "needs_you", title: "Blocked issue" }),
      assessed("wki_2", "tsk_b", "ses_b", {
        state: "gated",
        gateStage: "implement",
        decisionId: "dcn_gate",
        title: "Approve me",
      }),
      // Finished implementation work stays a review of changes.
      automationItem("wki_3", {
        stage: "implement",
        state: "committed",
        taskId: "tsk_c",
        sessionId: "ses_c",
      }),
    ];
    assessments.wki_2 = assessment({
      itemId: "wki_2",
      taskId: "tsk_b",
      runId: "run_tsk_b",
      sessionId: "ses_b",
      status: "approval",
      decisionId: "dcn_gate",
      plan: "## Plan\n\nDo it.",
    });
    open = [decision("dcn_gate", { sessionId: "ses_b", title: "Implement the plan" })];
    useSyncStore.setState({
      tasks: {
        tsk_a: fromAutomation("tsk_a", "wki_1", "ses_a"),
        tsk_b: fromAutomation("tsk_b", "wki_2", "ses_b"),
        tsk_c: fromAutomation("tsk_c", "wki_3", "ses_c"),
        tsk_m: task("tsk_m", { title: "Manual work", sessionId: "ses_m" }),
      },
    });
    const review = (id: string, taskId: string, sessionId: string) =>
      attention(id, { reason: "ready_for_review", taskId, sessionId, summary: `Summary ${id}` });
    return show(
      [
        attention("att_q", { sessionId: "ses_q" }),
        review("att_a", "tsk_a", "ses_a"),
        review("att_b", "tsk_b", "ses_b"),
        review("att_c", "tsk_c", "ses_c"),
        review("att_m", "tsk_m", "ses_m"),
      ],
      ["ses_q", "ses_a", "ses_b", "ses_c", "ses_m"].map((id) => session(id)),
    );
  }

  const itemRequests = () =>
    fetcher.mock.calls
      .map(([url]) => String(url))
      .filter((u) => /\/automations\/[^/]+\/items/.test(u));

  it("lists a blocked plan under Needs input and an approval under Plans to review", async () => {
    scene();
    const plans = await screen.findByTestId("attention-group-plans");
    expect(within(plans).getByText("Plans to review")).toBeTruthy();
    const planRows = within(plans).getAllByTestId("attention-row");
    expect(planRows).toHaveLength(1);
    expect(planRows[0]!.textContent).toContain("#2 Approve me");
    expect(planRows[0]!.textContent).toContain("Awaiting approval");
    // Its decision is marked on the row, not listed again.
    expect(within(planRows[0]!).getByTestId("attention-decision")).toBeTruthy();
    expect(screen.queryByTestId("attention-group-decisions")).toBeNull();

    const input = screen.getByTestId("attention-group-needs_input");
    const inputRows = within(input).getAllByTestId("attention-row");
    expect(inputRows).toHaveLength(2);
    expect(inputRows[1]!.textContent).toContain("#1 Blocked issue");
    expect(inputRows[1]!.textContent).toContain("Needs your answer");

    const review = screen.getByTestId("attention-group-ready_for_review");
    expect(within(review).getAllByTestId("attention-row")).toHaveLength(2);
    const sections = [...document.querySelectorAll("section[data-testid^='attention-group-']")].map(
      (s) => s.getAttribute("data-testid"),
    );
    expect(sections).toEqual([
      "attention-group-needs_input",
      "attention-group-plans",
      "attention-group-ready_for_review",
    ]);
    // The count is the same: every item once, the attached decision not again.
    expect(screen.getByText("Open").closest("button")?.textContent).toBe("Open5");
    // One automation read, for the automation's tasks only, with a limit.
    expect(itemRequests().length).toBeGreaterThan(0);
    expect(itemRequests().every((u) => u.includes("/api/automations/aut_1/items?limit=500"))).toBe(
      true,
    );
  });

  it("opens an approval with its decision once and no diff, and finished work with its diff", async () => {
    scene();
    const plans = await screen.findByTestId("attention-group-plans");
    fireEvent.click(within(plans).getByTestId("attention-row"));
    const detail = await screen.findByTestId("assessment-detail");
    await within(detail).findByTestId("assessment-plan");
    expect(screen.getAllByTestId("decision-dcn_gate")).toHaveLength(1);
    expect(within(detail).queryByRole("link", { name: "Review changes" })).toBeNull();
    // The pane uses the width it has: no centered tile.
    const pane = screen.getByTestId("attention-detail");
    expect(pane.className).not.toContain("max-w-[90ch]");
    expect(pane.className).toContain("@container");

    const review = screen.getByTestId("attention-group-ready_for_review");
    const work = within(review)
      .getAllByTestId("attention-row")
      .find((r) => r.textContent?.includes("Task tsk_c"))!;
    fireEvent.click(work);
    await waitFor(() => expect(screen.queryByTestId("assessment-detail")).toBeNull());
    expect(screen.getByRole("link", { name: "Review changes" }).getAttribute("href")).toBe(
      "/code/ses_c?tab=changes",
    );
  });

  it("opens a plan in the phone's sheet too", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      scene();
      const plans = await screen.findByTestId("attention-group-plans");
      fireEvent.click(within(plans).getByTestId("attention-row"));
      const detail = await screen.findByTestId("assessment-detail");
      await within(detail).findByTestId("assessment-plan");
      expect(screen.getAllByTestId("decision-dcn_gate")).toHaveLength(1);
      expect(screen.queryByTestId("attention-detail")).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });
});
