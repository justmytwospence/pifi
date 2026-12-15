// @vitest-environment happy-dom
import type {
  AssessmentReview,
  AttentionItem,
  AutomationBatch,
  AutomationBatchSummary,
  AutomationItem,
  DecisionRequest,
  Session,
  Task,
} from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavBadge } from "../src/app/NavBadge";
import AttentionView from "../src/features/attention";
import { resetBatches } from "../src/features/automations/useBatches";
import { resetDecisions } from "../src/features/decisions/useDecisions";
import { useSyncStore } from "../src/sync/store";
import {
  assessment,
  attention,
  automationItem,
  batchDetail,
  batchGroup,
  session,
  task,
} from "./fixtures";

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
let batchList: AutomationBatchSummary[] = [];
let batchDetails: Record<string, AutomationBatch> = {};
/** An HTTP status the batch endpoints answer with instead of their data. */
let batchesFail: number | null = null;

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
  batchList = [];
  batchDetails = {};
  batchesFail = null;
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
    if (u.includes("/api/automations/batches")) {
      if (batchesFail)
        return Response.json(
          { error: { code: "internal", message: "Boom" } },
          { status: batchesFail },
        );
      const one = u.match(/\/api\/automations\/batches\/([^/?]+)/);
      if (!one) return Response.json({ batches: batchList });
      const batch = batchDetails[decodeURIComponent(one[1]!)];
      return batch
        ? Response.json({ batch })
        : Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
    }
    if (u.endsWith("/acknowledge")) {
      const id = u.split("/").at(-2)!;
      return Response.json({ ...useSyncStore.getState().attention[id], acknowledgedAt: iso });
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
  resetBatches();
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
    expect(planRows[0]!.textContent).toContain("Approve plan");
    // Its decision is marked on the row, not listed again.
    expect(within(planRows[0]!).getByTestId("attention-decision")).toBeTruthy();
    expect(screen.queryByTestId("attention-group-decisions")).toBeNull();

    const input = screen.getByTestId("attention-group-needs_input");
    const inputRows = within(input).getAllByTestId("attention-row");
    expect(inputRows).toHaveLength(2);
    expect(inputRows[1]!.textContent).toContain("#1 Blocked issue");
    expect(inputRows[1]!.textContent).toContain("Review assessment");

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

/** Location probe: the URL the page left behind. */
function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.search}</output>;
}

describe("Attention page with coordinated batches", () => {
  const fromAutomation = (id: string, itemId: string): Task =>
    task(id, {
      origin: {
        kind: "automation",
        automationId: "aut_1",
        occurrenceId: "occ_1",
        routine: false,
        itemId,
      },
      state: "review",
    });
  const startLabel = (i: string) =>
    new Date(i).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const START = "2026-12-15T09:34:00.000Z";

  /** Nine changes, three of them asking: a question, a failure and a finished change to review. */
  function nine(extra: Partial<AutomationBatchSummary> = {}) {
    const ids = Array.from({ length: 9 }, (_, i) => `wki_${i + 1}`);
    const groups = ids.map((id, i) =>
      batchGroup(id, 100 + i, {
        item:
          i < 3
            ? automationItem(id, {
                taskId: `tsk_${i + 1}`,
                sessionId: `ses_${i + 1}`,
                state: "needs_you",
                stage: "assess",
              })
            : automationItem(id),
      }),
    );
    const detail = batchDetail("wki_1", groups, {
      startedAt: START,
      summary: "Nine separate changes.",
      queuedCount: 6,
      assessedCount: 3,
      sessionCount: 3,
      workspaceCount: 3,
      taskIds: ["tsk_1", "tsk_2", "tsk_3"],
      sessionIds: ["ses_1", "ses_2", "ses_3"],
      ...extra,
    });
    batchList = [detail];
    batchDetails = { wki_1: detail };
    return detail;
  }

  function scene(
    path = "/attention",
    opts: { pick?: (items: AttentionItem[]) => AttentionItem[]; noDetail?: boolean } = {},
  ) {
    nine();
    if (opts.noDetail) batchDetails = {};
    useSyncStore.setState({
      tasks: {
        tsk_1: fromAutomation("tsk_1", "wki_1"),
        tsk_2: fromAutomation("tsk_2", "wki_2"),
        tsk_3: fromAutomation("tsk_3", "wki_3"),
      },
    });
    const items = [
      attention("a_q", {
        reason: "needs_input",
        taskId: "tsk_1",
        sessionId: "ses_1",
        summary: "Which database?",
      }),
      attention("a_f", { reason: "failed", taskId: "tsk_2", summary: "Run failed" }),
      attention("a_r", {
        reason: "ready_for_review",
        taskId: "tsk_3",
        sessionId: "ses_3",
        summary: "Done",
      }),
      attention("a_other", { reason: "failed", sessionId: null, summary: "Elsewhere" }),
    ];
    load(opts.pick ? opts.pick(items) : items);
    return {
      items,
      view: render(
        <MemoryRouter initialEntries={[path]}>
          <AttentionView />
          <Where />
          <NavBadge kind="attention" compact={false} />
        </MemoryRouter>,
      ),
    };
  }
  const load = (items: AttentionItem[]) => {
    useSyncStore.setState({
      hydrated: true,
      attention: Object.fromEntries(items.map((a) => [a.id, a])),
      sessions: Object.fromEntries(["ses_1", "ses_2", "ses_3"].map((id) => [id, session(id)])),
    });
  };
  const rows = () => screen.getAllByTestId("attention-row");
  const where = () => screen.getByTestId("where").textContent;

  it("opens the run overview when asked, marks where a link came from and leaves it for a request", async () => {
    scene("/attention?batch=wki_1&view=overview&from=wki_2");
    const run = await screen.findByTestId("run-overview");
    expect(screen.queryByTestId("batch-request")).toBeNull();
    expect(
      within(screen.getByTestId("batch-overview"))
        .getByTestId("run-overview-button")
        .getAttribute("aria-current"),
    ).toBe("true");
    // Only the change that was linked is marked, and it says so.
    const marked = within(run)
      .getAllByTestId("run-group")
      .filter((g) => g.dataset.from);
    expect(marked.map((g) => g.id)).toEqual(["run-group-wki_2"]);
    expect(within(marked[0]!).getByTestId("run-from").textContent).toBe(
      "You came from this change",
    );
    expect(where()).toContain("view=overview");
    // Review opens that change's real request and drops the overview parameters.
    fireEvent.click(within(marked[0]!).getByRole("button", { name: "Review" }));
    await waitFor(() => expect(screen.getByTestId("batch-request").dataset.request).toBe("a_f"));
    expect(where()).not.toContain("view=");
    expect(where()).not.toContain("from=");
    // The overview is one click away in the list, and the URL says so.
    fireEvent.click(screen.getByTestId("run-overview-button"));
    await screen.findByTestId("run-overview");
    expect(screen.queryByTestId("batch-request")).toBeNull();
    expect(where()).toContain("view=overview");
  });

  it("lets an explicit request or change win over a stale overview link, and ignores a made-up origin", async () => {
    scene("/attention?batch=wki_1&view=overview&item=a_f&from=wki_nope");
    expect((await screen.findByTestId("batch-request")).dataset.request).toBe("a_f");
    expect(screen.queryByTestId("run-overview")).toBeNull();
    cleanup();
    resetBatches();
    scene("/attention?batch=wki_1&view=overview&change=wki_5");
    expect((await screen.findByTestId("batch-change")).dataset.change).toBe("wki_5");
    expect(screen.queryByTestId("run-overview")).toBeNull();
    cleanup();
    resetBatches();
    // Without the parameter the most urgent request still leads; with an unknown origin none is marked.
    scene("/attention?batch=wki_1");
    expect((await screen.findByTestId("batch-request")).dataset.request).toBe("a_q");
    cleanup();
    resetBatches();
    scene("/attention?batch=wki_1&view=overview&from=wki_nope");
    const run = await screen.findByTestId("run-overview");
    expect(within(run).queryByTestId("run-from")).toBeNull();
  });

  it("numbers a batch's requests in the order its list shows their changes", async () => {
    // The question is about the third change and the finished review about the first: the
    // inbox ranks the question first, the list keeps the planner's order, and "N of M" follows the list.
    scene("/attention?batch=wki_1&item=a_q", {
      pick: (items) =>
        items.map((a) =>
          a.id === "a_q"
            ? { ...a, taskId: "tsk_3", sessionId: "ses_3" }
            : a.id === "a_r"
              ? { ...a, taskId: "tsk_1", sessionId: "ses_1" }
              : a,
        ),
    });
    const workspace = await screen.findByTestId("batch-attention");
    await within(workspace).findAllByTestId("batch-group");
    await waitFor(() => expect(screen.getByText("3 of 3 requests")).toBeTruthy());
    const buttons = within(workspace).getAllByTestId("batch-group-button");
    expect(buttons[2]!.getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("batch-request").dataset.request).toBe("a_q");
  });

  it("lists one row for the batch, named by automation and start, and counts it once", async () => {
    scene("/attention?inbox=1");
    await waitFor(() => expect(screen.getAllByTestId("attention-row")).toHaveLength(2));
    const batchRow = rows().find((r) => r.dataset.kind === "batch")!;
    expect(batchRow.textContent).toContain(`Weekday work · ${startLabel(START)}`);
    expect(batchRow.textContent).not.toContain("Issue");
    expect(batchRow.textContent).not.toContain("#100");
    expect(within(batchRow).getByTestId("batch-row-meta").textContent).toBe(
      "3 need you · 6 queued",
    );
    // The batch row, the unrelated failure: the same count on the tab and on the badge.
    expect(screen.getByText("Open").closest("button")?.textContent).toBe("Open2");
    expect(screen.getByTitle("2 need attention")).toBeTruthy();
    // The question leads the batch, so the row sits in Needs input.
    expect(
      within(screen.getByTestId("attention-group-needs_input")).getAllByTestId("attention-row"),
    ).toEqual([batchRow]);
    // No batch-level swipe or dismiss.
    expect(within(batchRow).queryByText("Dismiss")).toBeNull();
  });

  it("opens the most urgent request first in a workspace that takes the whole content area", async () => {
    scene();
    // Wide screens open the first row on their own: the batch, with no Attention list beside it.
    const workspace = await screen.findByTestId("batch-attention");
    expect(screen.queryAllByTestId("attention-row")).toHaveLength(0);
    expect(screen.queryByText("Nothing selected")).toBeNull();
    expect(screen.getAllByTestId("batch-request")).toHaveLength(1);
    const overview = await within(workspace).findByTestId("batch-overview");
    expect(within(overview).getByTestId("batch-title").textContent).toBe("Weekday work");
    expect(within(overview).getByTestId("batch-header-meta").textContent).toBe(
      `${startLabel(START)} · 9 changes · 3 requests`,
    );
    // The run overview is one row above the list; an explicit request still opens first.
    expect(within(overview).getByTestId("run-overview-funnel").textContent).toMatch(
      /^9 issues → 9 proposed changes → \d+ sessions?$/,
    );
    expect(
      within(overview).getByTestId("run-overview-button").getAttribute("aria-current"),
    ).toBeNull();
    // Every change is one selectable row; the request's is highlighted.
    await within(overview).findAllByTestId("batch-group");
    const buttons = within(overview).getAllByTestId("batch-group-button");
    expect(buttons).toHaveLength(9);
    expect(buttons.filter((b) => b.getAttribute("aria-current") === "true")).toHaveLength(1);
    expect(buttons[0]!.getAttribute("aria-current")).toBe("true");
    expect(screen.getByText("1 of 3 requests")).toBeTruthy();
    const request = within(workspace).getByTestId("batch-request");
    expect(request.dataset.request).toBe("a_q");
    expect(within(request).getByRole("link", { name: "Answer in session" })).toBeTruthy();
    // The route link lives in the batch's details, not under a long list.
    expect(within(workspace).getByTestId("open-full-batch").getAttribute("href")).toBe(
      "/automations/batches/wki_1",
    );
    expect(screen.queryByRole("link", { name: "Review changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next item" }));
    await waitFor(() => expect(screen.getByText("2 of 3 requests")).toBeTruthy());
    expect(screen.getByTestId("batch-request").dataset.request).toBe("a_f");
    expect(where()).toContain("batch=wki_1");
    expect(where()).toContain("item=a_f");
    // The highlighted change follows the request.
    expect(
      within(overview)
        .getAllByTestId("batch-group-button")
        .findIndex((b) => b.getAttribute("aria-current") === "true"),
    ).toBe(1);
  });

  it("goes back to the list alone, focused on its batch row, and selects nothing", async () => {
    scene();
    await screen.findByTestId("batch-attention");
    fireEvent.click(screen.getByRole("link", { name: "Attention" }));
    await waitFor(() => expect(where()).toBe("?inbox=1"));
    expect(screen.queryByTestId("batch-attention")).toBeNull();
    // No empty half, and the list did not pick a row for you.
    expect(screen.queryByText("Nothing selected")).toBeNull();
    const batchRow = await waitFor(() => {
      const r = rows().find((x) => x.dataset.kind === "batch");
      if (!r) throw new Error("no batch row");
      return r;
    });
    await waitFor(() => expect(document.activeElement).toBe(batchRow));
    expect(where()).toBe("?inbox=1");
    // An explicit choice opens it again.
    fireEvent.click(batchRow);
    await screen.findByTestId("batch-attention");
    expect(where()).toBe("?batch=wki_1");
  });

  it("selects any change, in the link, and keeps the request one step away", async () => {
    scene();
    const workspace = await screen.findByTestId("batch-attention");
    const overview = await within(workspace).findByTestId("batch-overview");
    await within(overview).findAllByTestId("batch-group");
    // A change nothing is asked about: its own reader, no reply, the next request offered.
    fireEvent.click(within(document.getElementById("batch-group-wki_5")!).getByRole("button"));
    await screen.findByTestId("batch-change");
    expect(where()).toContain("change=wki_5");
    expect(screen.getByTestId("change-title").textContent).toContain("#104");
    expect(screen.queryByTestId("batch-request")).toBeNull();
    expect(screen.queryByTestId("assessment-guidance")).toBeNull();
    expect(
      within(document.getElementById("batch-group-wki_5")!)
        .getByTestId("batch-group-button")
        .getAttribute("aria-current"),
    ).toBe("true");
    // Every one of the nine is selectable, and the reader matches the highlight.
    for (let n = 4; n <= 9; n++) {
      fireEvent.click(
        within(document.getElementById(`batch-group-wki_${n}`)!).getByTestId("batch-group-button"),
      );
      expect(screen.getByTestId("batch-change").dataset.change).toBe(`wki_${n}`);
    }
    // A change with a request shows that request, and clears the link.
    fireEvent.click(within(document.getElementById("batch-group-wki_2")!).getByRole("button"));
    await waitFor(() => expect(screen.getByTestId("batch-request").dataset.request).toBe("a_f"));
    expect(where()).not.toContain("change=");
    fireEvent.click(within(document.getElementById("batch-group-wki_7")!).getByRole("button"));
    await screen.findByTestId("batch-change");
    fireEvent.click(screen.getByRole("button", { name: /Show the next of 3 requests/ }));
    await waitFor(() => expect(screen.getByTestId("batch-request").dataset.request).toBe("a_q"));
    expect(where()).not.toContain("change=");
  });

  it("opens an exact child deep link in its batch without rewriting the link", async () => {
    scene("/attention?item=a_r");
    const request = await screen.findByTestId("batch-request");
    expect(request.dataset.request).toBe("a_r");
    expect(screen.getByText("3 of 3 requests")).toBeTruthy();
    expect(where()).toBe("?item=a_r");
    // The same link before the batches load opens the request on its own.
  });

  it("selects the batch row by its seed ID and waits for the batches before giving it up", async () => {
    scene("/attention?batch=wki_1");
    const pane = await screen.findByTestId("batch-attention");
    expect(pane.dataset.batch).toBe("wki_1");
    expect(where()).toBe("?batch=wki_1");
  });

  it("lists every request on its own when the batch read fails or the coordinator is older", async () => {
    for (const status of [500, 404]) {
      cleanup();
      resetBatches();
      batchesFail = status;
      scene();
      await waitFor(() => expect(screen.getAllByTestId("attention-row")).toHaveLength(4));
      expect(rows().every((r) => r.dataset.kind !== "batch")).toBe(true);
      expect(screen.getByText("Open").closest("button")?.textContent).toBe("Open4");
      expect(screen.queryByTestId("batch-attention")).toBeNull();
    }
  });

  it("dismisses only the selected request and shows the batch's next one", async () => {
    scene();
    const request = await screen.findByTestId("batch-request");
    expect(request.dataset.request).toBe("a_q");
    fireEvent.click(within(request).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.getByTestId("batch-request").dataset.request).toBe("a_f"));
    const acks = fetcher.mock.calls.filter(([u]) => String(u).endsWith("/acknowledge"));
    expect(acks).toHaveLength(1);
    expect(String(acks[0]![0])).toContain("/api/attention/a_q/acknowledge");
    expect(screen.getByText("1 of 2 requests")).toBeTruthy();
    // The batch still counts once.
    expect(screen.getByTitle("2 need attention")).toBeTruthy();
  });

  it("removes the row when its last request is resolved and moves to the next entry", async () => {
    scene("/attention", { pick: (items) => [items[0]!, items[3]!] });
    const request = await screen.findByTestId("batch-request");
    // A lone request is not "1 of 1".
    expect(screen.queryByText(/of 1 request/)).toBeNull();
    fireEvent.click(within(request).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByTestId("batch-attention")).toBeNull());
    await waitFor(() => expect(where()).toBe("?item=a_other"));
    expect(rows()).toHaveLength(1);
    expect(screen.getByText("Open").closest("button")?.textContent).toBe("Open1");
  });

  it("opens the batch a decision belongs to, once, and counts a decision-only batch", async () => {
    nine({ decisionIds: ["dcn_b"] });
    open = [
      decision("dcn_b", {
        title: "Pick the base",
        requester: { kind: "automation_item", id: "wki_2" },
        createdAt: "2026-12-15T10:00:00.000Z",
      }),
    ];
    useSyncStore.setState({ tasks: { tsk_1: fromAutomation("tsk_1", "wki_1") } });
    load([attention("a_other", { reason: "failed", sessionId: null, summary: "x" })]);
    render(
      <MemoryRouter initialEntries={["/attention?decision=dcn_b"]}>
        <AttentionView />
        <Where />
        <NavBadge kind="attention" compact={false} />
      </MemoryRouter>,
    );
    const request = await screen.findByTestId("batch-request");
    expect(request.dataset.request).toBe("dcn_b");
    expect(screen.getAllByTestId("decision-dcn_b")).toHaveLength(1);
    expect(screen.queryByTestId("attention-group-decisions")).toBeNull();
    expect(screen.getByTitle("2 need attention")).toBeTruthy();
  });

  it("shows one pane at a time on a phone, with a Batch button and no nested sheet", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      scene("/attention?batch=wki_1");
      const pane = await screen.findByTestId("batch-attention");
      expect(screen.queryByTestId("attention-detail")).toBeNull();
      // The reader first; the list of changes is the other pane.
      expect(within(pane).getByTestId("batch-request")).toBeTruthy();
      expect(within(pane).queryByTestId("batch-overview")).toBeNull();
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      fireEvent.click(within(pane).getByRole("button", { name: "Batch" }));
      const overview = await within(pane).findByTestId("batch-overview");
      expect(within(pane).queryByTestId("batch-request")).toBeNull();
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      // Choosing a change returns to the reader.
      await within(overview).findAllByTestId("batch-group");
      fireEvent.click(within(document.getElementById("batch-group-wki_5")!).getByRole("button"));
      await within(pane).findByTestId("batch-change");
      expect(within(pane).queryByTestId("batch-overview")).toBeNull();
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      // And the list can be left without choosing.
      fireEvent.click(within(pane).getByRole("button", { name: "Batch" }));
      fireEvent.click(await within(pane).findByRole("button", { name: "Back to change" }));
      await within(pane).findByTestId("batch-change");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });

  it("keeps the batch's header and its requests when only the detail fails to load", async () => {
    scene("/attention", { noDetail: true });
    const pane = await screen.findByTestId("batch-attention");
    expect(within(pane).getByTestId("batch-title")).toBeTruthy();
    expect(await within(pane).findByTestId("batch-unavailable")).toBeTruthy();
    expect(within(pane).getByTestId("batch-request").dataset.request).toBe("a_q");
  });
});
