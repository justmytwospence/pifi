// @vitest-environment happy-dom
import type {
  AutomationBatch,
  AutomationBatchGroup,
  AutomationBatchSummary,
  DecisionRequest,
} from "@pifi/protocol";
import { ITEM_LABEL } from "@pifi/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BatchesView, BatchView } from "../src/features/automations/Batches";
import {
  refreshBatches,
  resetBatches,
  useBatch,
  useBatches,
} from "../src/features/automations/useBatches";
import { useOpenInClient } from "../src/features/clients/OpenInClient";
import { resetDecisions } from "../src/features/decisions/useDecisions";
import { useSyncStore } from "../src/sync/store";
import {
  attention,
  automationItem,
  batchDetail,
  batchGroup,
  batchSelection,
  batchSummary,
  session,
  task,
} from "./fixtures";

/* Synthetic batches only: no real issue titles or bodies. */

const iso = "2026-12-15T10:00:00.000Z";
const START = "2026-12-15T09:34:00.000Z";
const startLabel = (i: string) =>
  new Date(i).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const fetcher = vi.fn<typeof fetch>();
let list: AutomationBatchSummary[] = [];
let details: Record<string, AutomationBatch> = {};
/** Status the batch endpoints answer with instead of data, for the list and for one batch. */
let listFails: number | null = null;
let detailFails: number | null = null;
let openDecisions: DecisionRequest[] = [];

const failure = (status: number) =>
  Response.json({ error: { code: "internal", message: "Boom" } }, { status });

beforeEach(() => {
  list = [];
  details = {};
  listFails = null;
  detailFails = null;
  openDecisions = [];
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes("/api/session-families")) return Response.json({ waits: [], outcomes: [] });
    const one = u.match(/\/api\/automations\/batches\/([^/?]+)/);
    if (one) {
      if (detailFails) return failure(detailFails);
      const batch = details[decodeURIComponent(one[1]!)];
      return batch
        ? Response.json({ batch })
        : Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
    }
    if (u.includes("/api/automations/batches")) {
      return listFails ? failure(listFails) : Response.json({ batches: list });
    }
    if (u.includes("/api/decisions")) return Response.json({ decisions: openDecisions });
    if (u.includes("/answer")) return Response.json({ ...openDecisions[0], state: "answered" });
    if (u.includes("/assessment")) return Response.json({ assessment: null });
    if (/\/api\/automations\/[^/]+\/items/.test(u)) return Response.json([]);
    return Response.json({});
  });
});
afterEach(() => {
  cleanup();
  resetBatches();
  resetDecisions();
  useSyncStore.getState().reset();
  useOpenInClient.setState({ request: null });
  vi.unstubAllGlobals();
});

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/automations/batches" element={<BatchesView />} />
        <Route path="/automations/batches/:seedId" element={<BatchView />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The observed shape: nine issues, nine separate changes, one assessed, eight queued. */
function nineChanges(patch: Partial<AutomationBatch> = {}) {
  const groups: AutomationBatchGroup[] = Array.from({ length: 9 }, (_, i) => {
    const id = `wki_${i + 1}`;
    const number = 101 + i;
    return batchGroup(id, number, {
      title: `Change ${number}`,
      reason: `Reason ${number}`,
      item:
        i === 0
          ? automationItem(id, {
              state: "prepared",
              stage: "assess",
              reached: "plan",
              taskId: "tsk_1",
              sessionId: "ses_1",
              branch: "feature/change-101",
            })
          : automationItem(id, {
              waitReason: { code: "outside_hours", message: "Starts Wed 04:00" },
            }),
      workspaceId: i === 0 ? "wsp_1" : null,
      assessed: i === 0,
    });
  });
  const batch = batchDetail("wki_1", groups, {
    startedAt: START,
    phase: "waiting",
    assessedCount: 1,
    queuedCount: 8,
    runningCount: 0,
    sessionCount: 1,
    workspaceCount: 1,
    memberIds: groups.map((g) => g.id),
    taskIds: ["tsk_1"],
    sessionIds: ["ses_1"],
    ...patch,
  });
  list = [batch];
  details = { wki_1: batch };
  return batch;
}

describe("the Batches list", () => {
  it("lists working batches above finished ones, newest first, with discarded ones folded", async () => {
    list = [
      batchSummary("b_old", { startedAt: "2026-12-10T09:00:00.000Z", phase: "finished" }),
      batchSummary("b_new", { startedAt: "2026-12-14T09:00:00.000Z", phase: "finished" }),
      batchSummary("b_live", {
        startedAt: "2026-12-01T09:00:00.000Z",
        phase: "active",
        issueCount: 3,
        changeCount: 2,
        assessedCount: 1,
        queuedCount: 1,
        runningCount: 1,
        sessionCount: 1,
        workspaceCount: 1,
      }),
      batchSummary("b_plan", {
        startedAt: "2026-12-16T09:00:00.000Z",
        phase: "planning",
        issueCount: 4,
        changeCount: 0,
        queuedCount: 0,
      }),
      batchSummary("b_gone", { startedAt: "2026-12-12T09:00:00.000Z", phase: "discarded" }),
    ];
    mount("/automations/batches");
    await screen.findAllByTestId("batch-link");
    const open = within(screen.getByRole("region", { name: "Open runs" })).getAllByTestId(
      "batch-link",
    );
    expect(open.map((l) => l.getAttribute("href"))).toEqual([
      "/automations/batches/b_plan",
      "/automations/batches/b_live",
    ]);
    // Named by automation and start, with counts: never an issue title or a poll date.
    expect(open[0]!.textContent).toContain(
      `Weekday work · ${startLabel("2026-12-16T09:00:00.000Z")}`,
    );
    expect(open[0]!.textContent).toContain("Planning 4 issues");
    expect(open[0]!.textContent).not.toContain("proposed change");
    expect(open[1]!.textContent).toContain(
      "3 issues · 2 proposed changes · 1 assessed · 1 working · 1 queued",
    );
    expect(open[1]!.textContent).toContain("1 session · 1 worktree");
    const finished = within(screen.getByRole("region", { name: "Finished runs" }));
    expect(finished.getAllByTestId("batch-link").map((l) => l.getAttribute("href"))).toEqual([
      "/automations/batches/b_new",
      "/automations/batches/b_old",
    ]);
    const discarded = screen.getByTestId("batches-discarded") as HTMLDetailsElement;
    expect(discarded.open).toBe(false);
    expect(within(discarded).getByTestId("batch-link").getAttribute("href")).toBe(
      "/automations/batches/b_gone",
    );
  });

  it("filters by the automation in the link and can show all", async () => {
    list = [
      batchSummary("b_1", { automationId: "aut_1", automationName: "Weekday work" }),
      batchSummary("b_2", { automationId: "aut_2", automationName: "Nightly cleanup" }),
    ];
    mount("/automations/batches?automationId=aut_2");
    await screen.findAllByTestId("batch-link");
    expect(screen.getAllByTestId("batch-link").map((l) => l.getAttribute("href"))).toEqual([
      "/automations/batches/b_2",
    ]);
    expect(screen.getByTestId("batches-filter").textContent).toContain("Showing Nightly cleanup");
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    await waitFor(() => expect(screen.getAllByTestId("batch-link")).toHaveLength(2));
  });

  it("says when there are none, and when the read fails, and lets you retry", async () => {
    mount("/automations/batches");
    expect(await screen.findByText("No runs yet")).toBeTruthy();
    cleanup();
    resetBatches();
    listFails = 500;
    mount("/automations/batches");
    expect(await screen.findByText("Could not load runs")).toBeTruthy();
    listFails = null;
    list = [batchSummary("b_1")];
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findAllByTestId("batch-link")).length).toBe(1);
  });

  it("explains an older coordinator that has no batches", async () => {
    listFails = 404;
    mount("/automations/batches");
    expect(await screen.findByText(/does not list automation runs/)).toBeTruthy();
    expect(screen.queryByText("Could not load runs")).toBeNull();
  });
});

const rowOf = (id: string) => document.getElementById(`batch-group-${id}`)!;
const pick = (id: string) => fireEvent.click(within(rowOf(id)).getByTestId("batch-group-button"));

describe("one batch", () => {
  it("shows the nine-change case: a compact list, a header, and the first live change", async () => {
    nineChanges();
    useSyncStore.setState({
      automations: { aut_1: { id: "aut_1", name: "Weekday work", enabled: true } } as never,
    });
    mount("/automations/batches/wki_1");
    const overview = await screen.findByTestId("batch-overview");
    expect(screen.getByTestId("batch-title").textContent).toBe("Weekday work");
    expect(screen.getByTestId("batch-header-meta").textContent).toBe(
      `${startLabel(START)} · 9 changes`,
    );
    // The grouping disclosure is gone: the run overview is above the list, and the links stay.
    expect(screen.queryByTestId("batch-why")).toBeNull();
    expect(screen.getByTestId("run-overview-funnel").textContent).toBe(
      "9 issues → 9 proposed changes → 1 session",
    );
    expect(screen.getByTestId("batch-automation-link").getAttribute("href")).toBe(
      "/automations/aut_1",
    );
    expect(screen.getByTestId("batch-automation-link").textContent).toBe("Automation settings");
    // A back link, and the segmented strip says it in text.
    expect(screen.getByRole("link", { name: "Runs" }).getAttribute("href")).toBe(
      "/automations/batches",
    );
    expect(screen.getByTestId("batch-count-needs").textContent).toBe("1 need you");
    expect(screen.getByTestId("batch-count-waiting").textContent).toBe("8 waiting");
    expect(screen.queryByTestId("batch-count-working")).toBeNull();
    // Nothing is said about pull requests.
    expect(overview.textContent).not.toMatch(/pull request|PRs?\b(?! #)/);

    const sections = [...overview.querySelectorAll("section[data-testid^='batch-section-']")].map(
      (s) => [
        s.getAttribute("data-testid"),
        within(s as HTMLElement).getAllByTestId("batch-group").length,
      ],
    );
    expect(sections).toEqual([
      ["batch-section-needs", 1],
      ["batch-section-waiting", 8],
    ]);
    // Planner order inside the section; each row is a button with its issue and title only.
    const waiting = within(screen.getByTestId("batch-section-waiting")).getAllByTestId(
      "batch-group",
    );
    expect(waiting.map((g) => g.id)).toEqual(
      Array.from({ length: 8 }, (_, i) => `batch-group-wki_${i + 2}`),
    );
    expect(within(waiting[0]!).getByTestId("batch-group-numbers").textContent).toBe("#102");
    expect(waiting[0]!.textContent).toContain("Change 102");
    // The dot has a text alternative; the row says nothing else about waiting.
    expect(within(waiting[0]!).getByText(/Not started/).className).toContain("sr-only");
    expect(waiting[0]!.textContent).not.toContain("Starts Wed 04:00");
    expect(within(waiting[0]!).queryByTestId("batch-group-reason")).toBeNull();
    expect(within(waiting[0]!).queryByRole("link")).toBeNull();

    // A standalone run opens on its overview, with the planner's separate changes under it.
    const run = screen.getByTestId("run-overview");
    expect(within(run).getByTestId("run-funnel").textContent).toBe(
      "9 issues → 9 proposed changes → 1 session",
    );
    expect(within(run).getByTestId("batch-header-counts").textContent).toBe(
      "9 issues · 9 proposed changes · 1 assessed · 8 queued",
    );
    expect(within(run).getByTestId("batch-header-sessions").textContent).toBe(
      "1 session · 1 worktree",
    );
    expect(within(run).getByText("The planner kept these issues separate.")).toBeTruthy();
    expect(screen.queryByTestId("batch-change")).toBeNull();
    expect(screen.getByTestId("run-overview-button").getAttribute("aria-current")).toBe("true");
    // A change is read: its state, session, task, branch.
    pick("wki_1");
    const reader = await screen.findByTestId("batch-change");
    expect(screen.getByTestId("run-overview-button").getAttribute("aria-current")).toBeNull();
    expect(reader.dataset.change).toBe("wki_1");
    expect(
      within(rowOf("wki_1")).getByTestId("batch-group-button").getAttribute("aria-current"),
    ).toBe("true");
    expect(within(reader).getByText(ITEM_LABEL.prepared)).toBeTruthy();
    expect(within(reader).getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(
      "/code/ses_1",
    );
    expect(within(reader).getByRole("link", { name: "Task" }).getAttribute("href")).toBe(
      "/tasks/tsk_1",
    );
    expect(within(reader).queryByRole("link", { name: "Review changes" })).toBeNull();
    const branch = within(reader).getByText("feature/change-101");
    expect(branch.tagName).toBe("SPAN");
    expect(within(reader).getByRole("link", { name: "#101" }).getAttribute("href")).toBe(
      "https://github.com/acme/web/issues/101",
    );
    // No assessment is made up, and no reply offered.
    expect(screen.queryByTestId("assessment-guidance")).toBeNull();

    // Every change is selectable: a queued one shows why it waits and the planner's reason.
    for (let n = 2; n <= 9; n++) {
      pick(`wki_${n}`);
      expect(screen.getByTestId("batch-change").dataset.change).toBe(`wki_${n}`);
      expect(
        within(rowOf(`wki_${n}`))
          .getByTestId("batch-group-button")
          .getAttribute("aria-current"),
      ).toBe("true");
    }
    pick("wki_2");
    const second = screen.getByTestId("batch-change");
    expect(within(second).getByTestId("change-why").textContent).toBe("Starts Wed 04:00");
    expect(within(second).getByTestId("batch-group-reason").textContent).toBe("Reason 102");
    expect(second.textContent).toContain("Not started");
    expect(within(second).queryByRole("link", { name: /session|Task|Review/ })).toBeNull();
    expect(
      within(overview)
        .getAllByTestId("batch-group-button")
        .filter((b) => b.getAttribute("aria-current")),
    ).toHaveLength(1);
  });

  it("shows predecessors, a real pull request, a local review link, and holds", async () => {
    const groups = [
      batchGroup("wki_1", 101, {
        item: automationItem("wki_1", {
          state: "pr_open",
          reached: "pr",
          taskId: "tsk_1",
          sessionId: "ses_1",
          branch: "feature/one",
          pullRequest: { number: 7, url: "https://github.com/acme/web/pull/7", draft: false },
        }),
      }),
      batchGroup("wki_2", 102, {
        after: ["wki_1"],
        item: automationItem("wki_2", {
          hold: { code: "backlog", message: "Waiting for you to start it" },
        }),
      }),
      batchGroup("wki_3", 103, { after: ["wki_2", "wki_gone"], item: null }),
      batchGroup("wki_4", 104, {
        item: automationItem("wki_4", {
          state: "committed",
          reached: "commit",
          taskId: "tsk_4",
          sessionId: "ses_4",
          branch: "feature/four",
        }),
      }),
      batchGroup("wki_5", 105, {
        item: automationItem("wki_5", { state: "merged", reached: "pr", taskId: "tsk_5" }),
      }),
    ];
    const batch = batchDetail("wki_1", groups, {
      phase: "active",
      summary: "The first two share a data model; the rest are separate.",
    });
    list = [batch];
    details = { wki_1: batch };
    mount("/automations/batches/wki_1");
    await screen.findByTestId("batch-why-summary");
    expect(screen.getByTestId("batch-why-summary").textContent).toContain("share a data model");
    // The prerequisite and the hold are both said in the run overview's rows.
    expect(
      within(screen.getByTestId("run-overview")).getAllByTestId("run-group-after"),
    ).toHaveLength(2);
    expect(screen.getByTestId("run-group-hold").textContent).toBe("Waiting for you to start it");
    // Not all singletons? They are, but a stated summary does not replace nothing: both show.
    const sectionIds = [...document.querySelectorAll("section[data-testid^='batch-section-']")].map(
      (s) => s.getAttribute("data-testid"),
    );
    expect(sectionIds).toEqual([
      "batch-section-needs",
      "batch-section-waiting",
      "batch-section-finished",
    ]);
    // A real PR links out; the branch is then not repeated as text.
    pick("wki_1");
    let reader = await screen.findByTestId("batch-change");
    expect(within(reader).getByRole("link", { name: "PR #7" }).getAttribute("href")).toBe(
      "https://github.com/acme/web/pull/7",
    );
    expect(within(reader).queryByText("feature/one")).toBeNull();
    // Local review for work that reached a commit, with a branch but no PR as plain text.
    pick("wki_4");
    reader = screen.getByTestId("batch-change");
    expect(within(reader).getByRole("link", { name: "Review changes" }).getAttribute("href")).toBe(
      "/code/ses_4?tab=changes",
    );
    expect(within(reader).getByText("feature/four").tagName).toBe("SPAN");
    // Predecessors, by their issue numbers; one that is gone is not invented.
    expect(within(rowOf("wki_2")).getByTestId("batch-group-after").textContent).toBe("After #101");
    expect(within(rowOf("wki_3")).getByTestId("batch-group-after").textContent).toBe("After #102");
    pick("wki_2");
    reader = screen.getByTestId("batch-change");
    expect(within(reader).getByTestId("change-why").textContent).toBe(
      "Waiting for you to start it",
    );
    // A predecessor is one click away.
    fireEvent.click(within(within(reader).getByTestId("batch-group-after")).getByRole("button"));
    expect(screen.getByTestId("batch-change").dataset.change).toBe("wki_1");
    // A change that is no longer there is named so and offers nothing.
    pick("wki_3");
    reader = screen.getByTestId("batch-change");
    expect(reader.textContent).toContain("No longer in this batch");
    expect(within(reader).queryByRole("link", { name: /session|Task/ })).toBeNull();
    pick("wki_5");
    expect(
      within(screen.getByTestId("batch-change")).getByRole("link", { name: "Task" }),
    ).toBeTruthy();
  });

  it("says Planning before any change is proposed", async () => {
    const batch = batchDetail("wki_1", [], {
      phase: "planning",
      issueCount: 9,
      changeCount: 0,
      queuedCount: 0,
    });
    list = [batch];
    details = { wki_1: batch };
    mount("/automations/batches/wki_1");
    expect((await screen.findByTestId("batch-header-counts")).textContent).toBe(
      "Planning 9 issues",
    );
    expect(await screen.findByTestId("batch-no-changes")).toBeTruthy();
    expect(screen.queryByTestId("batch-header-sessions")).toBeNull();
  });

  it("shows Paused once for a turned-off automation, not Working or a repeated off message", async () => {
    nineChanges({ phase: "active", runningCount: 1 });
    useSyncStore.setState({
      automations: { aut_1: { id: "aut_1", name: "Weekday work", enabled: false } } as never,
    });
    mount("/automations/batches/wki_1");
    const waiting = await screen.findByTestId("batch-section-waiting");
    const overview = screen.getByTestId("batch-overview");
    expect(within(overview).getAllByText("Paused")).toHaveLength(1);
    expect(within(overview).queryByText("Working")).toBeNull();
    expect(waiting.textContent).not.toContain("Starts Wed 04:00");
    expect(waiting.textContent).not.toMatch(/automation is off/);
    // The explanation is said once, in the grouping details.
    expect(within(overview).getAllByText(/The automation is off/)).toHaveLength(1);
    expect(screen.getByTestId("batch-disabled")).toBeTruthy();
  });

  it("says Needs you, not Working, when nothing in an open batch is running", async () => {
    nineChanges({ phase: "active", runningCount: 0 });
    mount("/automations/batches/wki_1");
    const overview = await screen.findByTestId("batch-overview");
    expect(
      within(screen.getByTestId("batch-title").parentElement!).getByText("Needs you"),
    ).toBeTruthy();
    expect(overview).toBeTruthy();
  });

  it("labels a queued revision under Waiting, not Not started", async () => {
    const groups = [
      batchGroup("wki_1", 101, {
        item: automationItem("wki_1", {
          state: "queued",
          stage: "assess",
          taskId: "tsk_1",
          sessionId: "ses_1",
          revisionRequested: true,
          waitReason: { code: "concurrency", message: "Revision queued · waiting for a free slot" },
        }),
      }),
      batchGroup("wki_2", 102, { item: automationItem("wki_2") }),
    ];
    const batch = batchDetail("wki_1", groups, { phase: "active" });
    list = [batch];
    details = { wki_1: batch };
    mount("/automations/batches/wki_1");
    const waiting = await screen.findByTestId("batch-section-waiting");
    expect(within(waiting).getAllByTestId("batch-group")).toHaveLength(2);
    expect(within(rowOf("wki_1")).getByText(/Revision queued/).className).toContain("sr-only");
    expect(rowOf("wki_1").textContent).not.toContain("Not started");
    expect(within(rowOf("wki_2")).getByText(/Not started/)).toBeTruthy();
    expect(screen.queryByTestId("batch-section-working")).toBeNull();
    pick("wki_1");
    expect(screen.getByTestId("batch-change").textContent).toContain("Revision queued");
  });

  it("keeps a discarded plan read-only, with no links to deleted work", async () => {
    const groups = [
      batchGroup("wki_1", 101, {
        item: automationItem("wki_1", {
          state: "rejected",
          taskId: "tsk_gone",
          sessionId: "ses_gone",
        }),
      }),
      batchGroup("wki_2", 102, { item: null }),
    ];
    const batch = batchDetail("wki_1", groups, {
      phase: "discarded",
      queuedCount: 0,
    });
    list = [batch];
    details = { wki_1: batch };
    mount("/automations/batches/wki_1");
    await screen.findByTestId("batch-discarded");
    const overview = screen.getByTestId("batch-overview");
    expect(overview.dataset.phase).toBe("discarded");
    // Both changes can be read; neither offers work to open or an action to take.
    pick("wki_1");
    expect(screen.getByTestId("batch-change")).toBeTruthy();
    pick("wki_2");
    expect(screen.getByTestId("batch-change").textContent).toContain("Discarded");
    expect(screen.queryByRole("link", { name: /session|Task|Review/i })).toBeNull();
    expect(screen.queryByTestId("batch-request")).toBeNull();
    expect(screen.queryByTestId("assessment-guidance")).toBeNull();
    expect(within(overview).getByText("Discarded")).toBeTruthy();
    expect(within(rowOf("wki_2")).getByText(/Discarded/)).toBeTruthy();
  });

  it("shows loading, an error with Retry, a missing batch and an older coordinator", async () => {
    // Loading: the detail has not answered yet.
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const inner = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes("/batches/wki_1")) await gate;
      return inner(url, init);
    });
    nineChanges();
    mount("/automations/batches/wki_1");
    expect(await screen.findByLabelText(`Batch: Weekday work · ${startLabel(START)}`)).toBeTruthy();
    expect(screen.getByText("Loading the plan…")).toBeTruthy();
    await act(async () => release?.());
    await screen.findByTestId("batch-section-waiting");

    // Error: the header from the list stays, the plan retries.
    cleanup();
    resetBatches();
    fetcher.mockImplementation(inner);
    detailFails = 500;
    mount("/automations/batches/wki_1");
    expect(await screen.findByText("Could not load the plan")).toBeTruthy();
    expect(screen.getByTestId("batch-header-counts")).toBeTruthy();
    detailFails = null;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByTestId("batch-section-waiting");

    // Unknown seed.
    cleanup();
    resetBatches();
    list = [];
    details = {};
    mount("/automations/batches/wki_nope");
    expect(await screen.findByText("Run not found")).toBeTruthy();

    // An older coordinator: only the list's summary, said plainly.
    cleanup();
    resetBatches();
    nineChanges();
    detailFails = 501;
    mount("/automations/batches/wki_1");
    expect(await screen.findByTestId("batch-unavailable")).toBeTruthy();
    expect(screen.getByTestId("batch-header-counts")).toBeTruthy();
  });

  it("reads one pane at a time on a phone: wrapping text, no horizontal layout", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      nineChanges();
      mount("/automations/batches/wki_1");
      // The run overview first, with a Batch button to the list and no second pane beside it.
      const reader = await screen.findByTestId("run-overview");
      expect(screen.queryByTestId("batch-overview")).toBeNull();
      expect(reader.className).toContain("min-w-0");
      fireEvent.click(screen.getByRole("button", { name: "Batch" }));
      const overview = await screen.findByTestId("batch-overview");
      expect(screen.queryByTestId("batch-change")).toBeNull();
      expect(screen.getByTestId("batch-title").className).toContain("break-words");
      for (const g of within(overview).getAllByTestId("batch-group")) {
        expect(g.className).toContain("min-w-0");
      }
      // A change chosen in the list is read in the other pane.
      pick("wki_4");
      expect((await screen.findByTestId("batch-change")).dataset.change).toBe("wki_4");
      expect(screen.queryByTestId("batch-overview")).toBeNull();
      // The page shows no compact fold: a phone's page is the same workspace.
      expect(screen.queryByTestId("batch-changes-fold")).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });
});

describe("the run overview", () => {
  /** Eight issues planned as eight separate changes; the first two limited by capacity and order. */
  function eight(patch: Partial<AutomationBatch> = {}) {
    const groups = Array.from({ length: 8 }, (_, i) => {
      const id = `wki_${i + 1}`;
      return batchGroup(id, 101 + i, {
        after: i === 1 ? ["wki_1"] : [],
        item: automationItem(
          id,
          i === 1
            ? {
                waitReason: {
                  code: "review_backlog",
                  message: "Waiting for a review slot",
                },
              }
            : i === 0
              ? { state: "prepared", stage: "assess", taskId: "tsk_1", sessionId: "ses_1" }
              : {},
        ),
      });
    });
    const batch = batchDetail("wki_1", groups, {
      startedAt: START,
      phase: "active",
      sessionCount: 6,
      startKind: "watch",
      summary: "Independent fixes.",
      ...patch,
    });
    list = [batch];
    details = { wki_1: batch };
    return batch;
  }
  const run = () => screen.findByTestId("run-overview");

  it("answers why these issues, how they were divided and what waits, for a recorded run", async () => {
    eight({ selection: batchSelection() });
    mount("/automations/batches/wki_1");
    const view = await run();
    expect(within(view).getByTestId("run-overview-title").textContent).toBe(
      `Weekday work · ${startLabel(START)}`,
    );
    expect(within(view).getByTestId("run-why").textContent).toBe(
      "14 open issues matched your assignment rule. 6 were still in the retry cooldown. PiFi planned the remaining 8 as 8 separate changes.",
    );
    expect(within(view).getByTestId("run-funnel").textContent).toBe(
      "8 issues → 8 proposed changes → 6 sessions",
    );
    expect(view.textContent).toContain("Found by a poll");
    expect(within(view).getByText("Why these issues?")).toBeTruthy();
    expect(within(view).getByText("How the work was divided")).toBeTruthy();
    expect(within(view).getByText("What's waiting")).toBeTruthy();
    expect(within(view).getByText("Independent fixes.")).toBeTruthy();
    // Issue by issue, folded: left-out numbers with their local retry times.
    const details = within(view).getByTestId("run-selection-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText("See selection details")).toBeTruthy();
    expect(details.textContent).toContain("Left out (6)");
    expect(details.textContent).toContain("#201");
    expect(details.textContent).toContain(`can retry ${startLabel("2026-12-16T05:00:00.000Z")}`);
    // A capacity wait and a prerequisite are both said, not one hiding the other.
    const second = within(view).getAllByTestId("run-group")[1]!;
    expect(within(second).getByTestId("run-group-wait").textContent).toBe(
      "Waiting for a review slot",
    );
    expect(within(second).getByTestId("run-group-after").textContent).toBe(
      "Waits for #101 to finish first",
    );
    // Links only where the work exists.
    const [first, third] = [
      within(view).getAllByTestId("run-group")[0]!,
      view.querySelectorAll('[data-testid="run-group"]')[2] as HTMLElement,
    ];
    expect(within(first).getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(
      "/code/ses_1",
    );
    expect(within(third).queryByRole("link", { name: /session|Task/ })).toBeNull();
    expect(within(view).getByTestId("run-automation-link").getAttribute("href")).toBe(
      "/automations/aut_1",
    );
  });

  it("never implies a full scan when the read was partial", async () => {
    eight({ selection: batchSelection({ complete: false, excluded: [], excludedCount: 0 }) });
    mount("/automations/batches/wki_1");
    const why = (await within(await run()).findByTestId("run-why")).textContent;
    expect(why).toContain("The scan stopped before every matching issue was read");
    expect(why).toContain("PiFi planned its 8 issues as 8 separate changes.");
  });

  it("says plainly that an older run recorded no rules and keeps its history apart", async () => {
    eight({
      priorCooldowns: [{ number: 301, until: "2026-12-16T05:00:00.000Z" }],
    });
    mount("/automations/batches/wki_1");
    const view = await run();
    expect(within(view).getByTestId("run-why").textContent).toBe(
      "Selection rules weren't recorded for this run. PiFi planned its 8 issues as 8 separate changes.",
    );
    const details = within(view).getByTestId("run-selection-details");
    expect(details.textContent).toContain("Included issues (8)");
    expect(within(details).getByTestId("run-cooldowns").textContent).toContain("#301");
    expect(details.textContent).toContain("not proof that these issues matched");
    // The stored planner summary is shown; nothing is inferred from today's settings.
    expect(view.textContent).toContain("Independent fixes.");
    expect(view.textContent).not.toMatch(/matched your assignment rule/);
  });

  it("marks only a change the run really holds as where you came from", async () => {
    eight({ selection: batchSelection() });
    mount("/automations/batches/wki_1?view=overview&from=wki_3");
    const view = await run();
    const marked = within(view)
      .getAllByTestId("run-group")
      .filter((g) => g.dataset.from);
    expect(marked.map((g) => g.id)).toEqual(["run-group-wki_3"]);
    expect(within(marked[0]!).getByTestId("run-from").textContent).toBe(
      "You came from this change",
    );
    cleanup();
    resetBatches();
    mount("/automations/batches/wki_1?view=overview&from=wki_other");
    expect(within(await run()).queryByTestId("run-from")).toBeNull();
  });

  it("offers Open in… by the title of a run, for the run as a whole", async () => {
    eight({ selection: batchSelection() });
    mount("/automations/batches/wki_1");
    const view = await run();
    fireEvent.click(within(view).getByRole("button", { name: "Open in…" }));
    expect(useOpenInClient.getState().request).toMatchObject({
      target: { kind: "run", id: "wki_1" },
      label: within(view).getByTestId("run-overview-title").textContent,
    });
    // Asking changes nothing: the dialog reads, and no request was sent from here.
    expect(fetcher.mock.calls.some(([u]) => String(u).includes("/api/clients"))).toBe(false);
  });

  it("does not offer Open in… for a discarded plan", async () => {
    eight({ selection: batchSelection(), phase: "discarded", queuedCount: 0 });
    mount("/automations/batches/wki_1?view=overview");
    const view = await run();
    expect(within(view).queryByRole("button", { name: "Open in…" })).toBeNull();
  });

  it("opens a change from the sidebar and returns to the overview from its row", async () => {
    eight({ selection: batchSelection() });
    mount("/automations/batches/wki_1");
    await run();
    pick("wki_4");
    expect((await screen.findByTestId("batch-change")).dataset.change).toBe("wki_4");
    expect(screen.queryByTestId("run-overview")).toBeNull();
    fireEvent.click(screen.getByTestId("run-overview-button"));
    await run();
    expect(screen.queryByTestId("batch-change")).toBeNull();
  });

  it("labels a run row with its project, origin and outstanding reviews, and never Working for an idle run", async () => {
    list = [
      batchSummary("b_idle", {
        phase: "active",
        runningCount: 0,
        startKind: "manual",
        taskIds: ["tsk_1"],
        decisionIds: ["dcn_1"],
      }),
    ];
    useSyncStore.setState({
      tasks: {},
      attention: { att_1: attention("att_1", { reason: "ready_for_review", taskId: "tsk_1" }) },
    });
    mount("/automations/batches");
    const link = await screen.findByTestId("batch-link");
    expect(link.textContent).toContain("Acme web · Started manually");
    expect(link.textContent).toContain("Needs you");
    expect(link.textContent).not.toContain("Working");
    expect(screen.getByTestId("batch-link-reviews").textContent).toBe("2 reviews outstanding");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Automation runs");
  });
});

describe("outstanding requests on the batch page", () => {
  const approval = (): DecisionRequest => ({
    id: "dcn_gate",
    requester: { kind: "automation_item", id: "wki_1" },
    projectId: "prj_1",
    sessionId: "ses_1",
    title: "Implement the plan",
    body: "The plan is ready.",
    evidence: [],
    choices: [
      { id: "continue", kind: "continue", label: "Implement it", description: null },
      { id: "skip", kind: "skip", label: "Leave it as a plan", description: null },
    ],
    state: "open",
    snoozedUntil: null,
    answer: null,
    delivery: { kind: "internal" },
    createdAt: iso,
    updatedAt: iso,
  });

  it("answers a request exactly as Attention does, once and for that request only", async () => {
    nineChanges({ decisionIds: ["dcn_gate"] });
    openDecisions = [approval()];
    useSyncStore.setState({
      hydrated: true,
      tasks: {
        tsk_1: task("tsk_1", {
          origin: {
            kind: "automation",
            automationId: "aut_1",
            occurrenceId: "occ_1",
            routine: false,
            itemId: "wki_1",
          },
        }),
      },
      sessions: { ses_1: session("ses_1") },
      attention: {
        att_1: attention("att_1", {
          reason: "failed",
          taskId: "tsk_1",
          sessionId: "ses_1",
          summary: "The run failed",
        }),
      },
    });
    mount("/automations/batches/wki_1");
    const body = await screen.findByTestId("batch-page-body");
    // The run overview is the start; Review opens the one request of the change that holds it.
    expect(within(body).queryByTestId("batch-request")).toBeNull();
    fireEvent.click(
      within(await within(body).findByTestId("run-overview")).getByRole("button", {
        name: "Review",
      }),
    );
    const request = await within(body).findByTestId("batch-request");
    // The one request on this batch's page: the failed run, carrying its decision, shown once.
    expect(request.dataset.request).toBe("att_1");
    expect(within(body).queryByText(/of \d+ requests?/)).toBeNull();
    expect(within(request).getAllByTestId("decision-dcn_gate")).toHaveLength(1);
    // The list marks the change the request is about, and shows it selected.
    expect(
      within(rowOf("wki_1")).getByTestId("batch-group-button").getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.click(within(request).getByTestId("decision-choice-continue"));
    await waitFor(() =>
      expect(fetcher.mock.calls.filter(([u]) => String(u).includes("/answer"))).toHaveLength(1),
    );
    const [url, init] = fetcher.mock.calls.find(([u]) => String(u).includes("/answer"))!;
    expect(String(url)).toContain("/api/decisions/dcn_gate/answer");
    expect(JSON.parse(String(init?.body))).toEqual({ choice: "continue" });
    // Nothing else was posted: no bulk action across the batch.
    expect(fetcher.mock.calls.filter(([, i]) => i?.method === "POST")).toHaveLength(1);
  });

  it("shows only the overview when nothing waits on you", async () => {
    nineChanges();
    useSyncStore.setState({ hydrated: true });
    mount("/automations/batches/wki_1");
    await screen.findByTestId("batch-section-waiting");
    expect(screen.queryByTestId("batch-request")).toBeNull();
    expect(screen.queryByText("Waiting on you")).toBeNull();
  });
});

describe("the shared batch cache", () => {
  const batchCalls = () =>
    fetcher.mock.calls.filter(([u]) => /\/api\/automations\/batches(\?|$)/.test(String(u)));

  it("makes one request for any number of subscribers and none while nobody needs batches", async () => {
    list = [batchSummary("b_1")];
    const off = renderHook(() => useBatches({ enabled: false }));
    expect(batchCalls()).toHaveLength(0);
    expect(off.result.current.status).toBe("idle");
    const a = renderHook(() => useBatches());
    const b = renderHook(() => useBatches());
    await waitFor(() => expect(a.result.current.status).toBe("done"));
    expect(b.result.current.batches.map((x) => x.id)).toEqual(["b_1"]);
    expect(batchCalls()).toHaveLength(1);
    // Both read the same list after a refresh.
    list = [batchSummary("b_1"), batchSummary("b_2")];
    await act(async () => refreshBatches());
    expect(a.result.current.batches).toHaveLength(2);
    expect(b.result.current.batches).toHaveLength(2);
  });

  it("keeps what was shown when a refresh fails, and ignores an answer from before a reset", async () => {
    list = [batchSummary("b_1")];
    const a = renderHook(() => useBatches());
    await waitFor(() => expect(a.result.current.status).toBe("done"));
    listFails = 500;
    await act(async () => refreshBatches());
    expect(a.result.current.status).toBe("done");
    expect(a.result.current.batches).toHaveLength(1);

    listFails = null;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const inner = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (/\/api\/automations\/batches(\?|$)/.test(String(url))) await gate;
      return inner(url, init);
    });
    const slow = refreshBatches();
    act(() => resetBatches());
    await act(async () => {
      release?.();
      await slow;
    });
    expect(a.result.current.batches).toHaveLength(0);
    expect(a.result.current.status).toBe("idle");
  });

  it("refreshes when the records that decide a batch change", async () => {
    list = [batchSummary("b_1")];
    const { rerender } = renderHook(({ key }) => useBatches({ refreshKey: key }), {
      initialProps: { key: "a" },
    });
    await waitFor(() => expect(batchCalls()).toHaveLength(1));
    rerender({ key: "a,b" });
    await waitFor(() => expect(batchCalls()).toHaveLength(2));
  });

  it("starts a batch's detail from loading, and drops an answer for a batch it left", async () => {
    nineChanges();
    const other = batchDetail("wki_9", [batchGroup("wki_9", 9)], { summary: "Other" });
    details.wki_9 = other;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const inner = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes("/batches/wki_1")) await gate;
      return inner(url, init);
    });
    const { result, rerender } = renderHook(({ id }) => useBatch(id), {
      initialProps: { id: "wki_1" },
    });
    expect(result.current.state.status).toBe("loading");
    rerender({ id: "wki_9" });
    await waitFor(() => expect(result.current.state.status).toBe("done"));
    await act(async () => {
      release?.();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(result.current.state).toMatchObject({ status: "done", batch: { id: "wki_9" } });
    // No selection, nothing to read.
    rerender({ id: null as unknown as string });
    expect(result.current.state.status).toBe("idle");
  });
});
