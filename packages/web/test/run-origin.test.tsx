// @vitest-environment happy-dom
import type { AutomationBatchSummary, Task } from "@pifi/protocol";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunOrigin, resetRunOrigin } from "../src/features/automations/RunOrigin";
import { resetBatches } from "../src/features/automations/useBatches";
import { useSyncStore } from "../src/sync/store";
import { batchSummary, task } from "./fixtures";

/* Synthetic sessions, tasks and runs only. */

const START = "2026-12-15T11:12:00.000Z";
const startLabel = new Date(START).toLocaleString(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const fetcher = vi.fn<typeof fetch>();
let list: AutomationBatchSummary[] = [];
let listStatus = 200;
/** What the exact-member endpoint answers: a summary, null, or an HTTP status. */
let member: AutomationBatchSummary | null | number = null;

const fromAutomation = (id: string, itemId: string | undefined, patch: Partial<Task> = {}) =>
  task(id, {
    origin: {
      kind: "automation",
      automationId: "aut_1",
      occurrenceId: "occ_1",
      routine: false,
      itemId,
    },
    ...patch,
  });

const memberCalls = () =>
  fetcher.mock.calls.filter(([u]) => /\/api\/automations\/items\/[^/]+\/batch/.test(String(u)));

beforeEach(() => {
  list = [];
  listStatus = 200;
  member = null;
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockImplementation(async (url) => {
    const u = String(url);
    if (/\/api\/automations\/items\/[^/]+\/batch/.test(u)) {
      if (typeof member === "number")
        return Response.json({ error: { code: "x", message: "no" } }, { status: member });
      return Response.json({ batch: member });
    }
    if (u.includes("/api/automations/batches")) {
      return listStatus === 200
        ? Response.json({ batches: list })
        : Response.json({ error: { code: "x", message: "no" } }, { status: listStatus });
    }
    return Response.json({});
  });
  useSyncStore.setState({
    automations: { aut_1: { id: "aut_1", name: "uplft workdays", enabled: true } } as never,
  });
});
afterEach(() => {
  cleanup();
  resetBatches();
  resetRunOrigin();
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("RunOrigin", () => {
  it("shows nothing for manual work and never asks for batches", async () => {
    show(<RunOrigin task={task("tsk_1")} sessionId="ses_1" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("run-origin")).toBeNull();
    expect(screen.queryByTestId("started-by-automation")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("links the run found by its exact item, highlighting that change, without a second request", async () => {
    list = [
      batchSummary("wki_other", { memberIds: ["wki_9"] }),
      batchSummary("wki_1", {
        automationName: "uplft workdays",
        startedAt: START,
        memberIds: ["wki_1", "wki_2"],
      }),
    ];
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} sessionId="ses_2" />);
    const link = await screen.findByTestId("run-origin");
    expect(link.textContent).toBe(`Run: uplft workdays · ${startLabel}`);
    expect(link.getAttribute("href")).toBe("/automations/batches/wki_1?view=overview&from=wki_2");
    expect(screen.queryByTestId("started-by-automation")).toBeNull();
    expect(memberCalls()).toHaveLength(0);
  });

  it("is compact at narrow widths and keeps the full name for assistive tech", async () => {
    list = [batchSummary("wki_1", { startedAt: START, memberIds: ["wki_2"] })];
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} compact />);
    const link = await screen.findByTestId("run-origin");
    expect(link.textContent).toBe("View run");
    expect(link.getAttribute("aria-label")).toContain("Run: Weekday work");
  });

  it("does not match a run of another automation or project, or by name alone", async () => {
    list = [
      batchSummary("wki_x", { automationId: "aut_2", memberIds: ["wki_2"] }),
      batchSummary("wki_y", { projectId: "prj_2", memberIds: ["wki_2"] }),
      batchSummary("wki_z", { memberIds: ["wki_3"] }),
    ];
    member = null;
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} />);
    // No exact run: the automation's settings link, as before.
    const link = await screen.findByTestId("started-by-automation");
    expect(link.getAttribute("href")).toBe("/automations/aut_1");
    expect(link.textContent).toBe("Automation: uplft workdays");
    expect(screen.queryByTestId("run-origin")).toBeNull();
  });

  it("asks the exact member endpoint once for the open task, shared by every place that shows it", async () => {
    list = [];
    member = batchSummary("wki_old", {
      automationName: "uplft workdays",
      startedAt: START,
      memberIds: ["wki_2"],
    });
    const t = fromAutomation("tsk_2", "wki_2");
    show(
      <>
        <RunOrigin task={t} sessionId="ses_2" />
        <RunOrigin task={t} sessionId="ses_2" compact />
      </>,
    );
    const links = await screen.findAllByTestId("run-origin");
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBe(
      "/automations/batches/wki_old?view=overview&from=wki_2",
    );
    expect(memberCalls()).toHaveLength(1);
    expect(String(memberCalls()[0]![0])).toContain("/api/automations/items/wki_2/batch");
  });

  it("rejects an answer that is not this automation's run holding this item", async () => {
    member = batchSummary("wki_old", { automationId: "aut_2", memberIds: ["wki_2"] });
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} />);
    await screen.findByTestId("started-by-automation");
    cleanup();
    resetBatches();
    resetRunOrigin();
    member = batchSummary("wki_old", { memberIds: ["wki_77"] });
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} />);
    await waitFor(() => expect(memberCalls()).toHaveLength(2));
    await screen.findByTestId("started-by-automation");
    expect(screen.queryByTestId("run-origin")).toBeNull();
  });

  it("falls back to the automation's settings when the endpoint is missing or has no run", async () => {
    for (const answer of [404, null] as const) {
      cleanup();
      resetBatches();
      resetRunOrigin();
      member = answer;
      show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} />);
      const link = await screen.findByTestId("started-by-automation");
      expect(link.getAttribute("href")).toBe("/automations/aut_1");
      await waitFor(() => expect(memberCalls().length).toBeGreaterThan(0));
    }
  });

  it("uses the settings link and asks nothing more from a coordinator without runs", async () => {
    listStatus = 404;
    show(<RunOrigin task={fromAutomation("tsk_2", "wki_2")} />);
    await screen.findByTestId("started-by-automation");
    expect(memberCalls()).toHaveLength(0);
  });

  it("finds a run by the exact task or session when the task names no item", async () => {
    list = [batchSummary("wki_1", { startedAt: START, taskIds: ["tsk_2"], sessionIds: ["ses_2"] })];
    show(<RunOrigin task={fromAutomation("tsk_2", undefined)} sessionId="ses_2" />);
    const link = await screen.findByTestId("run-origin");
    expect(link.getAttribute("href")).toBe("/automations/batches/wki_1?view=overview");
  });

  it("tells two runs of one project apart by the item", async () => {
    list = [
      batchSummary("wki_a", { startedAt: "2026-12-14T09:00:00.000Z", memberIds: ["wki_1"] }),
      batchSummary("wki_b", { startedAt: START, memberIds: ["wki_5"] }),
    ];
    show(<RunOrigin task={fromAutomation("tsk_5", "wki_5")} />);
    const link = await screen.findByTestId("run-origin");
    expect(link.getAttribute("href")).toBe("/automations/batches/wki_b?view=overview&from=wki_5");
  });
});
