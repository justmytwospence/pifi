// @vitest-environment happy-dom
import type {
  Automation,
  AutomationItem,
  AutomationItemView,
  DecisionRequest,
} from "@pifi/protocol";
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
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToasts } from "../src/components/ui/Toast";
import AutomationsView from "../src/features/automations";
import ActivityView from "../src/features/automations/Activity";
import { draftToInput, emptyDraft } from "../src/features/automations/describe";
import {
  countsLine,
  GROUP_ORDER,
  GROUP_TITLE,
  ITEM_STATUS,
  ItemList,
  itemLabel,
} from "../src/features/automations/items";
import { ItemsSection, PreviewItems } from "../src/features/automations/panels";
import { resetDecisions } from "../src/features/decisions/useDecisions";
import { useGlobalItems } from "../src/features/palette/useGlobalItems";
import { useSyncStore } from "../src/sync/store";

const now = "2026-11-02T10:00:00.000Z";

function item(id: string, patch: Partial<AutomationItemView> = {}): AutomationItemView {
  return {
    id,
    automationId: "a1",
    key: `key-${id}`,
    attempt: 1,
    projectId: "alpha",
    title: `Item ${id}`,
    subject: { kind: "project" },
    state: "running",
    stage: null,
    level: "pr",
    reached: "none",
    declaredBranch: null,
    aliases: [],
    parent: null,
    baseHead: null,
    decisionId: null,
    gateStage: null,
    pending: [],
    blocked: null,
    resumeState: null,
    restoreHead: null,
    refreshedAt: null,
    fixes: 0,
    proposal: null,
    hold: null,
    waitReason: null,
    note: null,
    occurrenceId: null,
    taskId: null,
    sessionId: null,
    hostId: null,
    branch: null,
    base: null,
    head: null,
    pullRequest: null,
    previewUrl: null,
    checks: null,
    costUsd: null,
    startedAt: null,
    endedAt: null,
    createdAt: now,
    updatedAt: now,
    automationName: "Overnight issues",
    projectName: "Alpha",
    ...patch,
  };
}

const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  cleanup();
  resetDecisions();
  useSyncStore.getState().reset();
  vi.unstubAllGlobals();
});

const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("ItemList", () => {
  it("has a status for every group's states", () => {
    expect(Object.keys(ITEM_STATUS)).toHaveLength(17);
    expect(GROUP_ORDER).toEqual([
      "ready",
      "needs_you",
      "in_progress",
      "failed",
      "held",
      "nothing",
      "landed",
    ]);
  });

  it("renders the groups in report order with their counts", () => {
    show(
      <ItemList
        items={[
          item("1", { state: "merged" }),
          item("2", { state: "running" }),
          item("3", { state: "held", hold: { code: "skip_label", message: "Has a skip label" } }),
          item("4", { state: "pr_open" }),
          item("5", { state: "queued" }),
          item("6", { state: "failed" }),
          item("7", { state: "needs_you" }),
          item("8", { state: "no_change" }),
          item("9", { state: "pushed" }),
        ]}
      />,
    );
    const sections = [...document.querySelectorAll<HTMLElement>("section[data-group]")];
    expect(sections.map((s) => s.dataset.group)).toEqual(GROUP_ORDER);
    expect(sections.map((s) => s.querySelector("h2")?.firstChild?.textContent)).toEqual(
      GROUP_ORDER.map((g) => GROUP_TITLE[g]),
    );
    const counts = Object.fromEntries(
      sections.map((s) => [
        s.dataset.group,
        s.querySelectorAll("[data-testid=automation-item]").length,
      ]),
    );
    expect(counts).toEqual({
      ready: 2,
      needs_you: 1,
      in_progress: 2,
      failed: 1,
      held: 1,
      nothing: 1,
      landed: 1,
    });
    expect(sections.map((s) => s.querySelector("h2")?.textContent)).toEqual([
      "Ready to review22 items",
      "Needs you11 item",
      "In progress22 items",
      "Failed11 item",
      "Held11 item",
      "Nothing to do11 item",
      "Landed11 item",
    ]);
  });

  it("leaves out groups with no items", () => {
    show(<ItemList items={[item("1", { state: "failed" })]} />);
    expect(document.querySelectorAll("section[data-group]")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: /Failed/ })).toBeTruthy();
  });

  it("links the pull request of a pr_open row and marks a draft", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "pr_open",
            branch: "12-fix-login",
            pullRequest: { number: 34, url: "https://github.com/acme/alpha/pull/34", draft: true },
          }),
          item("2", {
            state: "pr_open",
            pullRequest: { number: 35, url: "https://github.com/acme/alpha/pull/35", draft: false },
          }),
        ]}
      />,
    );
    const draft = screen.getByRole("link", { name: /PR #34/ });
    expect(draft.getAttribute("href")).toBe("https://github.com/acme/alpha/pull/34");
    expect(draft.textContent).toContain("draft");
    const ready = screen.getByRole("link", { name: /PR #35/ });
    expect(ready.getAttribute("href")).toBe("https://github.com/acme/alpha/pull/35");
    expect(ready.textContent).not.toContain("draft");
    expect(screen.getByText("12-fix-login")).toBeTruthy();
  });

  it("shows why a queued row is waiting", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "queued",
            waitReason: { code: "outside_hours", message: "Waiting for 23:00 (America/Denver)" },
          }),
        ]}
      />,
    );
    expect(screen.getByText("Waiting for 23:00 (America/Denver)")).toBeTruthy();
    expect(screen.getByText("Waiting to start")).toBeTruthy();
  });

  it("labels a queued revision on its own task as Revision queued, not Waiting to start", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "queued",
            stage: "assess",
            taskId: "tsk_1",
            sessionId: "ses_1",
            revisionRequested: true,
            waitReason: {
              code: "concurrency",
              message: "Revision queued · waiting for a free slot",
            },
          }),
          item("2", { state: "queued" }),
        ]}
      />,
    );
    expect(screen.getByText("Revision queued")).toBeTruthy();
    expect(screen.getByText("Revision queued · waiting for a free slot")).toBeTruthy();
    // The unstarted one keeps its own label.
    expect(screen.getAllByText("Waiting to start")).toHaveLength(1);
  });

  it("names the project and, when asked, the automation", () => {
    const { rerender } = show(<ItemList items={[item("1")]} />);
    expect(screen.getByText("Alpha")).toBeTruthy();
    rerender(
      <MemoryRouter>
        <ItemList items={[item("1")]} showAutomation />
      </MemoryRouter>,
    );
    expect(screen.getByText("Overnight issues · Alpha")).toBeTruthy();
  });

  it("offers another attempt only for a held item blocked from retrying", async () => {
    const onChanged = vi.fn();
    fetcher.mockResolvedValue(Response.json({}));
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          item("blocked", {
            state: "held",
            hold: { code: "retry_blocked", message: "Failed twice" },
          }),
          item("labelled", {
            state: "held",
            hold: { code: "skip_label", message: "Has a skip label" },
          }),
          item("failed", { state: "failed" }),
        ]}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "Allow another attempt" });
    expect(buttons).toHaveLength(1);
    expect(
      within(buttons[0]?.closest("article") as HTMLElement).getByText("Failed twice"),
    ).toBeTruthy();
    await act(async () => buttons[0]?.click());
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/automations/items/blocked/retry");
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe("POST");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("falls back to an unknown project name for items without one", () => {
    const { projectName: _name, automationName: _auto, ...plain } = item("1");
    show(<ItemList items={[plain as AutomationItem]} />);
    expect(screen.getByText("Unknown project")).toBeTruthy();
  });
});

describe("itemLabel for an assessment", () => {
  const base = { state: "gated" as const, stage: "assess" as const };
  it("says what the assessment asks of you", () => {
    expect(itemLabel({ ...base, assessmentDisposition: "choice" })).toBe("Choose an approach");
    expect(itemLabel({ ...base, state: "needs_you", assessmentDisposition: "choice" })).toBe(
      "Choose an approach",
    );
    expect(itemLabel({ ...base, gateStage: "implement" })).toBe("Approve plan");
    expect(itemLabel({ ...base, state: "prepared", assessmentDisposition: "verification" })).toBe(
      "Waiting for evidence",
    );
  });
  it("leaves other states, and a revision queued, as they were", () => {
    expect(itemLabel({ ...base, gateStage: "deliver" })).toBe("Waiting for your go-ahead");
    expect(itemLabel({ ...base, state: "prepared" })).toBe("Plan ready");
    expect(itemLabel({ state: "needs_you", stage: "assess" })).toBe("Needs you");
    expect(
      itemLabel({
        ...base,
        state: "queued",
        taskId: "tsk_1",
        revisionRequested: true,
        assessmentDisposition: "choice",
      }),
    ).toBe("Revision queued");
  });
});

describe("ItemList from a newer backend", () => {
  it("lists an unknown state under Needs you with its raw name", () => {
    show(<ItemList items={[item("1", { state: "deploy_ready" as never })]} />);
    const section = document.querySelector<HTMLElement>("section[data-group=needs_you]");
    expect(within(section as HTMLElement).getByText("Deploy ready")).toBeTruthy();
    expect(countsLine([{ state: "deploy_ready" as never, blocked: null }])).toBe("1 needs you");
  });

  it("renders a blocked item in an unknown state instead of throwing", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "deploying" as never,
            blocked: { code: "frozen" as never, message: "It is frozen", files: [] },
          }),
        ]}
      />,
    );
    expect(screen.getByText("Deploying")).toBeTruthy();
    expect(screen.getByText("It is frozen")).toBeTruthy();
  });

  it("labels a running item in an unknown stage with its state, and unknown events raw", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "running",
            stage: "review" as never,
            hold: { code: "frozen" as never, message: "Frozen" },
            waitReason: { code: "moon_phase" as never, message: "Waiting for the moon" },
            pending: [{ event: "label_added" as never, since: now, message: null, until: null }],
          }),
        ]}
      />,
    );
    const row = screen.getByTestId("automation-item");
    expect(row.getAttribute("aria-label")).toBe("Working: Item 1");
    expect(screen.getByText("Label added")).toBeTruthy();
    expect(screen.getByText("Frozen")).toBeTruthy();
  });

  it("shows an unknown preview state as its raw text", () => {
    show(
      <PreviewItems
        errors={[]}
        items={[
          {
            projectId: "p",
            projectName: "Alpha",
            title: "One",
            state: "deferred" as never,
            message: null,
          },
        ]}
      />,
    );
    expect(screen.getByText("One")).toBeTruthy();
    expect(screen.getByText("deferred")).toBeTruthy();
  });
});

const issue = (number: number, title: string) => ({
  nodeId: `node-${number}`,
  repository: "acme/alpha",
  number,
  title,
  url: `https://github.com/acme/alpha/issues/${number}`,
});

function decisionRequest(id: string): DecisionRequest {
  return {
    id,
    requester: { kind: "automation", id: "a1" },
    projectId: "alpha",
    title: "Start implementing?",
    body: "The plan is ready.",
    evidence: [],
    choices: [{ id: "go", kind: "custom", label: "Go ahead", description: null }],
    state: "open",
    snoozedUntil: null,
    answer: null,
    delivery: { kind: "internal" },
    createdAt: now,
    updatedAt: now,
  };
}

describe("ItemList work that stays open", () => {
  it("lists a blocked pr_open item under Needs you with its message and files", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "pr_open",
            blocked: {
              code: "conflict",
              message: "It conflicts with main",
              files: ["src/a.ts", "src/b.ts"],
            },
          }),
        ]}
      />,
    );
    const section = document.querySelector<HTMLElement>("section[data-group=needs_you]");
    expect(section).toBeTruthy();
    expect(document.querySelector("section[data-group=ready]")).toBeNull();
    const row = within(section as HTMLElement);
    expect(row.getByText("Pull request open")).toBeTruthy();
    expect(row.getByText("It conflicts with main")).toBeTruthy();
    const summary = row.getByText("2 conflicting files");
    expect(summary.closest("details")?.open).toBe(false);
    expect(row.getByText("src/a.ts")).toBeTruthy();
    expect(row.getByText("src/b.ts")).toBeTruthy();
  });

  it("shows a pending event with its message, and the branch it is stacked on", () => {
    show(
      <ItemList
        items={[
          item("1", {
            state: "pr_open",
            branch: "12-fix",
            parent: { itemId: null, branch: "feature/base" },
            pending: [
              { event: "base_moved", since: now, message: "Next update after 14:00", until: null },
              { event: "checks_failed", since: now, message: null, until: null },
            ],
          }),
          // A time it waits for is shown in the reader's own time zone, not the server's text.
          item("2", {
            state: "pushed",
            pending: [
              {
                event: "base_moved",
                since: now,
                message: "Next update after 22:26 UTC",
                until: "2026-11-02T22:26:00.000Z",
              },
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText("Base moved · Next update after 14:00")).toBeTruthy();
    const local = new Date("2026-11-02T22:26:00.000Z").toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(screen.getByText(`Base moved · Next update after ${local}`)).toBeTruthy();
    expect(screen.queryByText(/22:26 UTC/)).toBeNull();
    expect(screen.getByText("Checks failed")).toBeTruthy();
    expect(screen.getByText("feature/base").parentElement?.textContent).toBe(
      "Stacked on feature/base",
    );
  });

  it("wraps branch names that have no hyphens to break at", () => {
    const long = "spencer/very_long_branch_name_without_any_hyphens_at_all_to_break_at";
    show(
      <ItemList
        items={[
          item("1", {
            state: "pr_open",
            branch: long,
            parent: { itemId: null, branch: `${long}_base` },
            subject: { kind: "branch", branch: `${long}_subject` },
          }),
        ]}
      />,
    );
    const fact = screen.getByText(long);
    expect(fact.className).toContain("break-all");
    expect(fact.parentElement?.className).toContain("min-w-0");
    expect(screen.getByText(`${long}_base`).className).toContain("break-all");
    expect(screen.getByText(`${long}_subject`).className).toContain("break-all");
  });

  it("renders a branch subject and the other issues of an issue", () => {
    show(
      <ItemList
        items={[
          item("1", { title: "Take over", subject: { kind: "branch", branch: "fix/login" } }),
          item("2", {
            title: "Title",
            subject: {
              kind: "issue",
              ...issue(12, "Title"),
              also: [issue(15, "B"), issue(18, "C")],
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText("fix/login")).toBeTruthy();
    expect(screen.getByRole("link", { name: "#12" }).parentElement?.textContent).toBe(
      "#12 + #15 + #18: Title",
    );
    expect(screen.getByRole("link", { name: "#15" }).getAttribute("href")).toBe(issue(15, "B").url);
  });

  it("does not offer reserved planning members for manual combination", () => {
    const subject = (n: number) => ({
      kind: "issue" as const,
      ...issue(n, `Issue ${n}`),
      also: [],
    });
    show(
      <ItemList
        items={[
          item("seed", {
            subject: subject(1),
            coordination: {
              phase: "planning",
              refreshed: false,
              candidates: [
                { id: "seed", number: 1, nodeId: "node1", digest: "a" },
                { id: "reserved", number: 2, nodeId: "node2", digest: "b" },
              ],
            },
          }),
          item("reserved", { subject: subject(2) }),
          item("other", { subject: subject(3) }),
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Combine with…" })).toBeNull();
  });

  it("shows a coordinated group title, rationale and multiline brief", () => {
    show(
      <ItemList
        items={[
          item("group", {
            title: "Original",
            subject: { kind: "issue", ...issue(12, "Original"), also: [issue(15, "Other")] },
            coordination: {
              phase: "grouped",
              seedId: "group",
              title: "Shared change",
              reason: "One behavior",
              after: [],
            },
            note: "Change: shared\nLater: extension",
          }),
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "#12" }).parentElement?.textContent).toBe(
      "#12 + #15: Shared change",
    );
    expect(screen.getByText("One behavior")).toBeTruthy();
    expect(screen.getByText(/Change: shared/).className).toContain("whitespace-pre-wrap");
  });

  it("links grouped work, and a planning seed, to its batch and plain work to none", () => {
    show(
      <ItemList
        items={[
          item("g", {
            coordination: {
              phase: "grouped",
              seedId: "wki_seed",
              title: "Shared change",
              reason: "One behavior",
              after: [],
            },
          }),
          item("p", {
            coordination: {
              phase: "planning",
              refreshed: false,
              candidates: [
                { id: "p", number: 1, nodeId: "n1", digest: "a".repeat(64) },
                { id: "q", number: 2, nodeId: "n2", digest: "b".repeat(64) },
              ],
            },
          }),
          item("plain"),
        ]}
      />,
    );
    const links = screen.getAllByTestId("item-batch-link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/automations/batches/wki_seed",
      "/automations/batches/p",
    ]);
    const plain = screen
      .getAllByTestId("automation-item")
      .find((a) => a.getAttribute("aria-label")?.includes("Item plain"))!;
    expect(within(plain).queryByTestId("item-batch-link")).toBeNull();
  });

  it("embeds the decision card of a gated item with its proposal, then reloads on answer", async () => {
    const onChanged = vi.fn();
    fetcher.mockImplementation(async (url) =>
      String(url).startsWith("/api/decisions?")
        ? Response.json({ decisions: [decisionRequest("dec_9")] })
        : Response.json(decisionRequest("dec_9")),
    );
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          item("1", {
            state: "gated",
            decisionId: "dec_9",
            gateStage: "implement",
            proposal: { combine: [issue(15, "Sibling")], reason: "They touch the same code" },
          }),
        ]}
      />,
    );
    expect(await screen.findByTestId("decision-dec_9")).toBeTruthy();
    expect(screen.getByText("Proposes doing these together:")).toBeTruthy();
    expect(screen.getByText("#15 Sibling")).toBeTruthy();
    expect(screen.getByText("They touch the same code")).toBeTruthy();
    expect(document.querySelector("section[data-group=needs_you]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Go ahead/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("shows no decision card while the request is not loaded", async () => {
    fetcher.mockResolvedValue(Response.json({ decisions: [] }));
    show(<ItemList items={[item("1", { state: "gated", decisionId: "dec_9" })]} />);
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(screen.queryByTestId("decision-dec_9")).toBeNull();
  });

  it("shows an accepted item as landed, like a merged one", () => {
    show(<ItemList items={[item("1", { state: "accepted" })]} />);
    expect(document.querySelector("section[data-group=landed]")).toBeTruthy();
    expect(screen.getByText("Accepted")).toBeTruthy();
    expect(ITEM_STATUS.accepted).toEqual(ITEM_STATUS.merged);
  });

  it("starts an item held because it was skipped at its start", async () => {
    const onChanged = vi.fn();
    fetcher.mockImplementation(async (url) =>
      String(url).startsWith("/api/decisions?")
        ? Response.json({ decisions: [] })
        : Response.json({}),
    );
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          item("s1", { state: "held", hold: { code: "skipped", message: "You skipped it" } }),
        ]}
      />,
    );
    await act(async () => screen.getByRole("button", { name: "Start it" }).click());
    const call = fetcher.mock.calls.find(([u]) => String(u).endsWith("/release"));
    expect(call?.[0]).toBe("/api/automations/items/s1/release");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("starts an item held with backlog", async () => {
    const onChanged = vi.fn();
    fetcher.mockImplementation(async (url) =>
      String(url).startsWith("/api/decisions?")
        ? Response.json({ decisions: [] })
        : Response.json({}),
    );
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          item("b1", {
            state: "held",
            hold: { code: "backlog", message: "It matched before you turned this on" },
          }),
        ]}
      />,
    );
    await act(async () => screen.getByRole("button", { name: "Start it" }).click());
    const call = fetcher.mock.calls.find(([u]) => String(u).endsWith("/release"));
    expect(call?.[0]).toBe("/api/automations/items/b1/release");
    expect(call?.[1]?.method).toBe("POST");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("combines with another issue item of the same automation and project", async () => {
    const onChanged = vi.fn();
    fetcher.mockResolvedValue(Response.json({}));
    const issueItem = (id: string, n: number, patch: Partial<AutomationItemView> = {}) =>
      item(id, {
        title: `Issue ${n}`,
        state: "queued",
        subject: { kind: "issue", ...issue(n, `Issue ${n}`), also: [] },
        ...patch,
      });
    show(
      <ItemList
        onChanged={onChanged}
        items={[
          issueItem("i1", 1),
          issueItem("i2", 2),
          issueItem("i3", 3, { automationId: "other" }),
          issueItem("i4", 4, { projectId: "beta" }),
          issueItem("i5", 5, { taskId: "t1" }),
          issueItem("i6", 6, { state: "pr_open" }),
        ]}
      />,
    );
    const rows = screen.getAllByTestId("automation-item");
    const first = rows.find((r) => r.textContent?.includes("Issue 1")) as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "Combine with…" }));
    const options = screen.getAllByRole("menuitem");
    expect(options.map((o) => o.textContent)).toEqual(["#2 Issue 2"]);
    await act(async () => fireEvent.click(options[0] as HTMLElement));
    const call = fetcher.mock.calls.find(([u]) => String(u).endsWith("/combine"));
    expect(call?.[0]).toBe("/api/automations/items/i1/combine");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ from: "i2" });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("offers Combine with… on a gated item only while it is at its plan", () => {
    fetcher.mockResolvedValue(Response.json({ decisions: [] }));
    const issueItem = (id: string, n: number, patch: Partial<AutomationItemView> = {}) =>
      item(id, {
        title: `Issue ${n}`,
        subject: { kind: "issue", ...issue(n, `Issue ${n}`), also: [] },
        ...patch,
      });
    show(
      <ItemList
        items={[
          issueItem("plan", 1, { state: "gated", stage: "assess", gateStage: "implement" }),
          issueItem("deliver", 2, {
            state: "gated",
            stage: "implement",
            gateStage: "deliver",
            taskId: "t2",
          }),
          issueItem("refresh", 3, { state: "gated", stage: "deliver", gateStage: "refresh" }),
          issueItem("fix", 4, { state: "gated", stage: "deliver", gateStage: "fix" }),
          issueItem("free", 5, { state: "queued" }),
        ]}
      />,
    );
    const offered = screen
      .getAllByRole("button", { name: "Combine with…" })
      .map((b) => b.closest("article")?.querySelector("a")?.textContent);
    expect(offered).toEqual(["#1", "#5"]);
  });

  it("hides Combine with… when there is nothing to combine with", () => {
    fetcher.mockResolvedValue(Response.json({ decisions: [] }));
    show(
      <ItemList
        items={[
          item("1", {
            state: "queued",
            subject: { kind: "issue", ...issue(1, "Only"), also: [] },
          }),
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Combine with…" })).toBeNull();
  });
});

describe("Runs in the automation pages", () => {
  it("puts Runs between Automations and Activity in the page tabs", async () => {
    fetcher.mockResolvedValue(Response.json({ items: [], errors: [] }));
    show(<ActivityView />);
    const nav = await screen.findByRole("navigation", { name: "Automation pages" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Automations", "/automations"],
      ["Runs", "/automations/batches"],
      ["Activity", "/automations/activity"],
    ]);
    expect(links[2]!.getAttribute("aria-current")).toBe("page");
  });

  it("offers View runs for the automation next to its items", async () => {
    fetcher.mockResolvedValue(Response.json([item("1")]));
    show(<ItemsSection automationId="a 1" />);
    await screen.findByTestId("automation-item");
    expect(screen.getByRole("link", { name: "View runs" }).getAttribute("href")).toBe(
      "/automations/batches?automationId=a%201",
    );
  });
});

describe("ActivityView", () => {
  it("mounts without re-rendering forever and shows the items and the error", async () => {
    fetcher.mockResolvedValue(
      Response.json({
        items: [item("1", { state: "pr_open", title: "Fix the login" })],
        errors: [
          {
            automationId: "a1",
            automationName: "Overnight issues",
            projectId: "alpha",
            projectName: "Alpha",
            message: "Could not read the issues",
            at: now,
          },
        ],
      }),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    show(<ActivityView />);
    expect(await screen.findByText("Fix the login")).toBeTruthy();
    expect(screen.getByText(/Could not read the issues/).textContent).toBe(
      "Overnight issues, Alpha: Could not read the issues",
    );
    expect(screen.getByTestId("activity-errors")).toBeTruthy();
    expect(errors.mock.calls.flat().join("\n")).not.toMatch(/getSnapshot|Maximum update depth/);
    errors.mockRestore();
    const [url] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/^\/api\/automations\/activity\?since=/);
  });

  it("ignores a slow response for the filter it had before", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    fetcher.mockImplementation(async () => {
      if (gate.release)
        return Response.json({
          items: [item("new", { title: "From the 7 day request" })],
          errors: [],
        });
      await new Promise<void>((r) => {
        gate.release = r;
      });
      return Response.json({
        items: [item("old", { title: "From the 24 hour request" })],
        errors: [],
      });
    });
    show(<ActivityView />);
    await waitFor(() => expect(gate.release).not.toBeNull());
    fireEvent.change(screen.getByLabelText("Since"), { target: { value: "168" } });
    expect(await screen.findByText("From the 7 day request")).toBeTruthy();
    await act(async () => {
      gate.release?.();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByText("From the 24 hour request")).toBeNull();
    expect(screen.getByText("From the 7 day request")).toBeTruthy();
  });

  it("shows an error state when the activity cannot load", async () => {
    fetcher.mockResolvedValue(
      Response.json({ error: { code: "internal", message: "Boom" } }, { status: 500 }),
    );
    show(<ActivityView />);
    expect(await screen.findByText("Could not load automation activity")).toBeTruthy();
  });
});

describe("palette", () => {
  it("has a Go to Automation activity action", () => {
    const palette = renderHook(() => ({ items: useGlobalItems(), location: useLocation() }), {
      wrapper: MemoryRouter,
    });
    const action = palette.result.current.items.find((i) => i.id === "action:automation-activity");
    expect(action?.title).toBe("Go to Automation activity");
    expect(action?.group).toBe("Actions");
    act(() => action?.run());
    expect(palette.result.current.location.pathname).toBe("/automations/activity");
  });
});

describe("Run now on the Automations list", () => {
  const automation = (id: string, name: string, coordinate: boolean): Automation => ({
    ...draftToInput({
      ...emptyDraft({ projectId: "alpha", timezone: "UTC" }),
      name,
      title: "{{item.title}}",
      sourceKind: "watch",
      recipeKind: "staged",
      coordinateIssues: coordinate,
    }),
    id,
    nextAt: null,
    lastEvaluatedAt: null,
    lastOutcome: null,
    failureCount: 0,
    webhookTokenSet: false,
    createdAt: now,
    updatedAt: now,
  });

  beforeEach(() => {
    useToasts.setState({ toasts: [] });
    useSyncStore.setState({
      hydrated: true,
      automations: {
        aut_c: automation("aut_c", "Coordinated", true),
        aut_p: automation("aut_p", "Plain", false),
      },
    });
  });

  const respond = (occurrence: Record<string, unknown>) =>
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST" && String(url).endsWith("/run"))
        return Response.json({ occurrence, task: null }, { status: 201 });
      // Configuration and settings this coordinator does not have.
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    });

  it("offers Run batch now for a coordinated automation and says only that a start was requested", async () => {
    respond({ id: "occ_1", state: "fired", reason: "Batch start requested", outcome: null });
    show(<AutomationsView />);
    const batch = (await screen.findAllByRole("button", { name: "Run Coordinated batch now" }))[0]!;
    expect(batch.textContent).toBe("Run batch now");
    expect(batch.getAttribute("title")).toBe(
      "Starts this queue outside scheduled hours for up to four hours. Limits and approvals still apply.",
    );
    expect(screen.getAllByRole("button", { name: "Run Plain now" })[0]!.textContent).toBe(
      "Run now",
    );
    fireEvent.click(batch);
    await waitFor(() =>
      expect(useToasts.getState().toasts.map((t) => t.message)).toEqual([
        "Coordinated: Batch start requested",
      ]),
    );
    const run = fetcher.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(String(run[0])).toContain("/api/automations/aut_c/run");
  });

  it("says a poll-only run is checking for work, not that it started", async () => {
    respond({ id: "occ_2", state: "fired", reason: "Checked for work", outcome: null });
    show(<AutomationsView />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Run Plain now" }))[0]!);
    await waitFor(() =>
      expect(useToasts.getState().toasts.map((t) => t.message)).toEqual([
        "Plain: Checking for work",
      ]),
    );
  });
});
