// @vitest-environment happy-dom
import type { DecisionRequest } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Menu } from "../src/components/ui/Menu";
import { useToasts } from "../src/components/ui/Toast";
import type { AssessmentContext } from "../src/features/attention/AssessmentDetail";
import type { ReviewState } from "../src/features/attention/index";
import { ATTENTION_ACTION_HELP } from "../src/features/attention/logic";
import type { SyncStore } from "../src/sync/store";
import { assessment, attention, automationItem, interaction, session, task } from "./fixtures";

const mock = vi.hoisted(() => ({ state: {} as SyncStore }));

vi.mock("../src/sync/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/store")>()),
  useSyncStore: (selector: (state: SyncStore) => unknown) => selector(mock.state),
}));

beforeEach(() => {
  mock.state = {
    projects: {},
    tasks: {},
    sessions: { ses_1: session("ses_1") },
    hosts: {},
    interactions: {},
    attention: {},
  } as unknown as SyncStore;
});

/** The description a button with `label` is given (its tooltip and aria-describedby target). */
function describedAs(html: string, label: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const button = [...doc.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!button) return null;
  const id = button.getAttribute("aria-describedby");
  return {
    title: button.getAttribute("title"),
    description: id ? doc.getElementById(id)?.textContent : null,
  };
}

describe("attention action help", () => {
  it("says what Dismiss and Clear do and leave behind", () => {
    expect(ATTENTION_ACTION_HELP).toEqual({
      dismiss:
        "Marks it as seen and moves it to Dismissed; it stays open, and a question keeps flagging its session.",
      clear: "Resolves it now: the session loses this flag and the item moves to History.",
      clearNeedsInput:
        "Removes this session's Needs input flag and moves it to History; a question Pi is still waiting on stays.",
    });
  });

  it("gives Dismiss and Clear on the Attention page a tooltip and an accessible description", async () => {
    const { AttentionRow } = await import("../src/features/attention/index");
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AttentionRow item={attention("a", { reason: "ready_for_review" })} />
      </MemoryRouter>,
    );
    expect(describedAs(html, "Dismiss")).toEqual({
      title: ATTENTION_ACTION_HELP.dismiss,
      description: ATTENTION_ACTION_HELP.dismiss,
    });
    expect(describedAs(html, "Clear")).toEqual({
      title: ATTENTION_ACTION_HELP.clear,
      description: ATTENTION_ACTION_HELP.clear,
    });
  });

  it("shows the terminal explanation from an unsupported interaction", async () => {
    const { AttentionRow } = await import("../src/features/attention/index");
    mock.state.interactions.int_u = interaction("int_u", {
      sessionId: "ses_1",
      source: { kind: "unsupported_custom", title: null },
      title: "Waiting in the terminal",
      state: "unsupported",
      presentation: {
        t: "section",
        children: [
          {
            t: "text",
            text: "An extension is showing its own interface in this session's terminal. Open the terminal (pifi tui) to answer it.",
          },
        ],
      },
    });
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AttentionRow
          item={attention("a", {
            reason: "unsupported_interaction",
            sessionId: "ses_1",
            interactionId: "int_u",
          })}
        />
      </MemoryRouter>,
    );
    const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
    expect(text).toContain("This dialog can only be answered in the terminal where Pi is running.");
    expect(text).not.toContain("In RPC mode");
  });

  it("uses a neutral explanation when the interaction is unavailable", async () => {
    const { AttentionRow } = await import("../src/features/attention/index");
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AttentionRow
          item={attention("a", {
            reason: "unsupported_interaction",
            sessionId: "ses_1",
            interactionId: "int_u",
          })}
        />
      </MemoryRouter>,
    );
    const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
    expect(text).toContain("This dialog can't be answered from PiFi.");
    expect(text).not.toContain("In RPC mode");
  });

  it("describes Clear Needs input in the session menu", async () => {
    const { sessionMenuItems } = await import("../src/features/code/ConversationHeader");
    const ctx = { session: { id: "ses_1", readOnly: false, archivedAt: null } } as never;
    const actions = { dismissAttention: () => {} } as never;
    const item = sessionMenuItems(ctx, actions, []).find((i) => i.id === "dismiss-attention");
    expect(item).toMatchObject({
      label: "Clear Needs input",
      description: ATTENTION_ACTION_HELP.clearNeedsInput,
    });
  });

  it("offers Open in… for a live terminal session only", async () => {
    const { sessionMenuItems } = await import("../src/features/code/ConversationHeader");
    const { useOpenInClient } = await import("../src/features/clients/OpenInClient");
    const live = { session: session("ses_1", { terminal: true, title: "Fix login" }) } as never;
    const item = sessionMenuItems(live, {} as never, []).find((i) => i.id === "open-in");
    expect(item).toMatchObject({ label: "Open in…" });
    (item as { onSelect: () => void }).onSelect();
    expect(useOpenInClient.getState().request).toMatchObject({
      target: { kind: "session", id: "ses_1" },
      label: "Fix login",
    });
    useOpenInClient.setState({ request: null });
    for (const patch of [
      { terminal: false },
      { terminal: true, runtime: "starting" as const },
      { terminal: true, archivedAt: "2026-11-02T10:00:00.000Z" },
      { terminal: true, readOnly: true },
      { terminal: true, provenance: "subagent" as const },
    ]) {
      const ctx = { session: session("ses_1", patch) } as never;
      expect(sessionMenuItems(ctx, {} as never, []).some((i) => i.id === "open-in")).toBe(false);
    }
  });

  it("renders a menu item's description as its tooltip and accessible description", () => {
    render(
      <Menu
        label="Session actions"
        trigger={(p) => (
          <button type="button" {...p}>
            Open
          </button>
        )}
        items={[
          {
            id: "dismiss-attention",
            label: "Clear Needs input",
            description: ATTENTION_ACTION_HELP.clearNeedsInput,
            onSelect: () => {},
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByText("Open"));
    const item = screen.getByRole("menuitem", { name: "Clear Needs input" });
    expect(item.getAttribute("title")).toBe(ATTENTION_ACTION_HELP.clearNeedsInput);
    expect(document.getElementById(item.getAttribute("aria-describedby")!)?.textContent).toBe(
      ATTENTION_ACTION_HELP.clearNeedsInput,
    );
  });
});

/* ------------------------------------------------------------------ */
/* Assessed plans                                                      */
/* ------------------------------------------------------------------ */

const fetcher = vi.fn<typeof fetch>();
const iso = "2026-11-02T10:00:00.000Z";

function decision(id: string, patch: Partial<DecisionRequest> = {}): DecisionRequest {
  return {
    id,
    requester: { kind: "automation_item", id: "wki_1" },
    projectId: "prj_1",
    sessionId: "ses_1",
    title: `Implement the plan: ${id}`,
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
    ...patch,
  };
}

const PLAN = [
  "## Recommendation",
  "",
  "Ship it as three sequential PRs.",
  "",
  "```ts",
  "const PIFI_BRIEF = 'example, kept';",
  "```",
].join("\n");

const review = (
  kind: AssessmentContext["kind"],
  patch: Partial<AssessmentContext> = {},
  itemPatch: Parameters<typeof automationItem>[1] = {},
): ReviewState => ({
  status: "done",
  error: null,
  reload: vi.fn(),
  context: {
    kind,
    item: automationItem("wki_1", {
      state: kind === "blocked" ? "needs_you" : kind === "approval" ? "gated" : "prepared",
      gateStage: kind === "approval" ? "implement" : null,
      stage: "assess",
      taskId: "tsk_1",
      sessionId: "ses_1",
      title: "Make the login page remember the last account and explain why",
      ...itemPatch,
    }),
    siblings: [],
    capped: false,
    ...patch,
  },
});

const reviewItem = (patch = {}) =>
  attention("att_1", {
    reason: "ready_for_review",
    taskId: "tsk_1",
    sessionId: "ses_1",
    summary: "Ready for review: the plan",
    ...patch,
  });

function serveAssessment(byItem: Record<string, unknown>) {
  fetcher.mockImplementation(async (url) => {
    const u = String(url);
    const m = u.match(/\/api\/automations\/items\/([^/]+)\/assessment/);
    if (m) return Response.json({ assessment: byItem[m[1]!] ?? null });
    if (u.includes("/api/decisions")) return Response.json({ decisions: [] });
    return Response.json({});
  });
}

const posts = () =>
  fetcher.mock.calls.filter(([, init]) => init?.method === "POST") as [string, RequestInit][];

describe("an assessed plan in Attention", () => {
  beforeEach(() => {
    fetcher.mockReset();
    vi.stubGlobal("fetch", fetcher);
    sessionStorage.clear();
    useToasts.setState({ toasts: [] });
    mock.state = {
      ...mock.state,
      projects: { prj_1: { id: "prj_1", name: "Web" } },
      tasks: { tsk_1: task("tsk_1", { currentRunId: "run_1", sessionId: "ses_1" }) },
      automations: { aut_1: { id: "aut_1", name: "Overnight issues" } },
    } as unknown as SyncStore;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const row = async (
    item: ReturnType<typeof reviewItem>,
    r?: ReviewState,
    nav?: { position: number; total: number },
  ) => {
    const { AttentionRow } = await import("../src/features/attention/index");
    return render(
      <MemoryRouter>
        <AttentionRow item={item} review={r} nav={nav} />
      </MemoryRouter>,
    );
  };

  it("keeps Review changes for finished work, and hides the position when it is alone", async () => {
    await row(reviewItem(), undefined, { position: 1, total: 1 });
    expect(screen.getByRole("link", { name: "Review changes" }).getAttribute("href")).toBe(
      "/code/ses_1?tab=changes",
    );
    expect(screen.queryByText("1 of 1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous item" })).toBeNull();
    cleanup();
    await row(reviewItem(), undefined, { position: 1, total: 2 });
    expect(screen.getByText("1 of 2")).toBeTruthy();
    // The title wraps on its own line; the line above names the status and project once.
    expect(screen.getByTestId("attention-title").textContent).toBe("Task tsk_1");
  });

  it("offers no diff while its automation item loads, and the session with Retry if it fails", async () => {
    await row(reviewItem(), { status: "loading", context: null, error: null, reload: vi.fn() });
    expect(screen.queryByRole("link", { name: "Review changes" })).toBeNull();
    cleanup();
    const reload = vi.fn();
    await row(reviewItem(), {
      status: "error",
      context: null,
      error: new Error("Coordinator unreachable"),
      reload,
    });
    expect(screen.queryByRole("link", { name: "Review changes" })).toBeNull();
    const sessions = screen.getAllByRole("link", { name: "Open session" });
    expect(sessions.map((l) => l.getAttribute("href"))).toContain("/code/ses_1");
    expect(sessions.some((l) => l.textContent === "Open session")).toBe(true);
    expect(screen.getByRole("link", { name: "Task" }).getAttribute("href")).toBe("/tasks/tsk_1");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalled();
  });

  it("shows a blocked plan's open question first, then the plan once, folded, with the reply pinned after", async () => {
    serveAssessment({
      wki_1: assessment({
        brief: {
          change: "Remember the last account.",
          defaults: "",
          blockers: "Should signing out forget the account?",
          followUp: "Add a setting later.",
        },
        plan: PLAN,
      }),
    });
    await row(reviewItem(), review("blocked"));
    const detail = await screen.findByTestId("assessment-detail");
    await within(detail).findByTestId("assessment-plan");
    expect(within(detail).getByTestId("assessment-status").textContent).toBe("Review assessment");
    // The full title wraps, with the issue number linked.
    const title = within(detail).getByTestId("assessment-title");
    expect(title.textContent).toBe(
      "#1: Make the login page remember the last account and explain why",
    );
    expect(within(title).getByRole("link", { name: "#1" }).getAttribute("href")).toBe(
      "https://github.com/acme/web/issues/1",
    );
    // The question comes first, then the one document, then the folded summary; the reply is
    // pinned after all of it, outside what scrolls.
    const order = ["assessment-blockers", "assessment-investigation", "assessment-plan"]
      .map((id) => within(detail).getByTestId(id))
      .map((el) => [...detail.querySelectorAll("*")].indexOf(el));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const scroller = within(detail).getByTestId("reader-scroll");
    const guidance = within(detail).getByTestId("assessment-guidance");
    expect(scroller.contains(guidance)).toBe(false);
    expect(
      scroller.compareDocumentPosition(guidance) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const blockers = within(detail).getByTestId("assessment-blockers");
    // The callout names what is still unresolved, in the agent's words.
    expect(within(blockers).getByRole("heading", { name: "Still unresolved" })).toBeTruthy();
    expect(blockers.textContent).toContain("Should signing out forget the account?");
    // The change leads; empty parts are left out and the follow-up goes with the evidence.
    expect(within(detail).getByTestId("assessment-change").textContent).toContain(
      "Remember the last account.",
    );
    expect(within(detail).queryByTestId("assessment-defaults")).toBeNull();
    // The whole plan, and the rest of the brief, are folded by default but stay in the page.
    const investigation = within(detail).getByTestId(
      "assessment-investigation",
    ) as HTMLDetailsElement;
    expect(investigation.open).toBe(false);
    expect(within(investigation).getByText("Investigation and evidence")).toBeTruthy();
    expect(within(investigation).getByTestId("assessment-follow-up").textContent).toContain(
      "Add a setting later.",
    );
    expect(within(detail).getByTestId("assessment-plan").closest("details")).toBe(investigation);
    // The plan is rendered as Markdown, its code kept as written.
    const plan = within(detail).getByTestId("assessment-plan");
    expect(within(plan).getByRole("heading", { name: "Recommendation" })).toBeTruthy();
    expect(plan.textContent).toContain("const PIFI_BRIEF = 'example, kept';");
    expect(
      within(detail).getByText("Requests a revised plan. Does not approve implementation."),
    ).toBeTruthy();
    expect(within(detail).getByPlaceholderText("Reply about #1…")).toBeTruthy();
    // Links to the session, task and automation, out of the reading flow; never a diff for a plan.
    const links = within(detail).getByTestId("assessment-links");
    expect(links.closest("details")).toBe(within(detail).getByTestId("assessment-details"));
    expect(within(links).getByRole("link", { name: "Open session" }).getAttribute("href")).toBe(
      "/code/ses_1",
    );
    expect(within(links).getByRole("link", { name: "Task" }).getAttribute("href")).toBe(
      "/tasks/tsk_1",
    );
    expect(within(links).getByRole("link", { name: "Automation" }).getAttribute("href")).toBe(
      "/automations/aut_1",
    );
    expect(screen.queryByRole("link", { name: "Review changes" })).toBeNull();
    // No approval is made up for a blocked plan; Clear and Dismiss stay apart.
    expect(screen.queryByTestId(/^decision-/)).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("moves the corner Ask PiFi pill aside while the reply box is on screen", async () => {
    const { useAskDock } = await import("../src/features/desk/AskCorner");
    serveAssessment({ wki_1: assessment({ plan: PLAN }) });
    const view = await row(reviewItem(), review("blocked"));
    await screen.findByTestId("assessment-guidance");
    expect(useAskDock.getState().covered).toBe(1);
    view.unmount();
    expect(useAskDock.getState().covered).toBe(0);
  });

  it("sends guidance once: keeps the draft and says why on failure, clears it on success", async () => {
    serveAssessment({ wki_1: assessment({ plan: PLAN }) });
    await row(reviewItem(), review("blocked"));
    const box = await screen.findByTestId("assessment-guidance");
    const send = within(box).getByRole("button", { name: "Queue reply" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const input = within(box).getByLabelText("Your guidance");
    fireEvent.change(input, { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  Keep the account until sign out.  " } });
    expect(sessionStorage.getItem("pifi:assessment-guidance:tsk_1:run_1")).toBe(
      "  Keep the account until sign out.  ",
    );
    expect(send.disabled).toBe(false);

    let fail = true;
    fetcher.mockImplementation(async (url, init) => {
      const u = String(url);
      if (init?.method === "POST" && u.endsWith("/api/automations/items/wki_1/revise")) {
        if (fail)
          return Response.json(
            { error: { code: "conflict", message: "The plan changed since you read it" } },
            { status: 409 },
          );
        return Response.json(automationItem("wki_1", { state: "running", stage: "assess" }));
      }
      if (u.includes("/assessment"))
        return Response.json({ assessment: assessment({ plan: PLAN }) });
      return Response.json({});
    });
    fireEvent.click(send);
    await within(box).findByText("The plan changed since you read it");
    expect((input as HTMLTextAreaElement).value).toBe("  Keep the account until sign out.  ");
    expect(sessionStorage.getItem("pifi:assessment-guidance:tsk_1:run_1")).not.toBeNull();
    expect(posts()).toHaveLength(1);

    fail = false;
    fireEvent.click(send);
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(String(posts()[1]![1].body))).toEqual({
      runId: "run_1",
      decisionId: null,
      feedback: "Keep the account until sign out.",
    });
    expect(sessionStorage.getItem("pifi:assessment-guidance:tsk_1:run_1")).toBeNull();
    expect(useToasts.getState().toasts.map((t) => t.message)).toContain("Plan revision queued");
  });

  it("keeps each run's draft apart", async () => {
    sessionStorage.setItem("pifi:assessment-guidance:tsk_1:run_1", "Draft for run one");
    sessionStorage.setItem("pifi:assessment-guidance:tsk_2:run_9", "Draft for another task");
    serveAssessment({ wki_1: assessment() });
    await row(reviewItem(), review("blocked"));
    const box = await screen.findByTestId("assessment-guidance");
    const input = within(box).getByLabelText("Your guidance") as HTMLTextAreaElement;
    expect(input.value).toBe("Draft for run one");
    fireEvent.change(input, { target: { value: "Changed" } });
    expect(sessionStorage.getItem("pifi:assessment-guidance:tsk_1:run_1")).toBe("Changed");
    expect(sessionStorage.getItem("pifi:assessment-guidance:tsk_2:run_9")).toBe(
      "Draft for another task",
    );
  });

  it("keeps the draft of a reply across a reload of the page", async () => {
    sessionStorage.setItem("pifi:assessment-guidance:tsk_1:run_1", "Draft from before");
    serveAssessment({ wki_1: assessment() });
    await row(reviewItem(), review("blocked"));
    const box = await screen.findByTestId("assessment-guidance");
    expect((within(box).getByLabelText("Your guidance") as HTMLTextAreaElement).value).toBe(
      "Draft from before",
    );
  });

  it("says why a reply cannot be sent, and does not send it", async () => {
    serveAssessment({
      wki_1: assessment({ replyUnavailable: "Its host is offline. Reply once it reconnects." }),
    });
    await row(reviewItem(), review("blocked"));
    const box = await screen.findByTestId("assessment-guidance");
    fireEvent.change(within(box).getByLabelText("Your guidance"), { target: { value: "Go" } });
    expect(within(box).getByTestId("assessment-reply-unavailable").textContent).toBe(
      "Its host is offline. Reply once it reconnects.",
    );
    expect(
      (within(box).getByRole("button", { name: "Queue reply" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows the real approval once, other decisions once, and the reply only after asking for a revision", async () => {
    serveAssessment({
      wki_1: assessment({ status: "approval", decisionId: "dcn_gate", plan: PLAN }),
    });
    const item = {
      ...reviewItem(),
      decisions: [
        decision("dcn_gate"),
        decision("dcn_other", { requester: { kind: "x", id: "y" } }),
      ],
    };
    await row(item, review("approval", {}, { decisionId: "dcn_gate" }));
    await screen.findByTestId("assessment-plan");
    expect(screen.getByTestId("assessment-status").textContent).toBe("Approve plan");
    expect(screen.getAllByTestId("decision-dcn_gate")).toHaveLength(1);
    expect(
      within(screen.getByTestId("assessment-approval")).getByTestId("decision-dcn_gate"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("attention-item-decisions")).getByTestId("decision-dcn_other"),
    ).toBeTruthy();
    // The approval is above the fold; the plan it approves stays folded below it.
    const all = [...document.querySelectorAll("*")];
    expect(all.indexOf(screen.getByTestId("assessment-approval"))).toBeLessThan(
      all.indexOf(screen.getByTestId("assessment-investigation")),
    );
    expect((screen.getByTestId("assessment-investigation") as HTMLDetailsElement).open).toBe(false);
    // No reply yet; asking for a revision shows it, distinct from the approval.
    expect(screen.queryByTestId("assessment-guidance")).toBeNull();
    const ask = screen.getByRole("button", { name: "Request a revision" });
    expect(ask.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ask);
    const box = await screen.findByTestId("assessment-guidance");
    expect(ask.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId("decision-dcn_gate")).toHaveLength(1);
    expect(within(box).getByRole("button", { name: "Queue reply" })).toBeTruthy();
    expect(posts()).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Review changes" })).toBeNull();
  });

  const choiceDecision = (patch: Partial<DecisionRequest> = {}) =>
    decision("dcn_choice", {
      title: "Which approach should the login page take?",
      body: "Recommended: Keep the account\nIt is the smaller change.",
      choices: [
        { id: "option_1", kind: "custom", label: "Keep the account", description: null },
        { id: "option_0", kind: "custom", label: "Forget the account", description: null },
      ],
      data: { purpose: "assessment_guidance", runId: "run_1" },
      ...patch,
    });
  const choiceBrief = {
    change: "Remember the last account.",
    defaults: "",
    blockers: "",
    followUp: "",
    recommendation: "Keep the account until sign out.",
    question: {
      text: "Which approach should the login page take?",
      choices: ["Forget the account", "Keep the account"],
      recommended: 1,
    },
  };

  it("leads a choice with its one real question, recommended first, and folds the evidence", async () => {
    serveAssessment({
      wki_1: assessment({
        status: "blocked",
        decisionId: "dcn_choice",
        brief: choiceBrief,
        plan: PLAN,
      }),
    });
    const other = decision("dcn_other", { requester: { kind: "x", id: "y" } });
    const item = { ...reviewItem(), decisions: [choiceDecision(), other] };
    await row(
      item,
      review("choice", {}, { assessmentDisposition: "choice", decisionId: "dcn_choice" }),
    );
    const detail = await screen.findByTestId("assessment-detail");
    await within(detail).findByTestId("assessment-choice");
    expect(within(detail).getByTestId("assessment-status").textContent).toBe("Choose an approach");
    expect(detail.getAttribute("data-kind")).toBe("choice");
    // The question once, as the real decision, with the recommended choice first.
    expect(within(detail).getAllByTestId("decision-dcn_choice")).toHaveLength(1);
    const buttons = within(within(detail).getByTestId("decision-dcn_choice"))
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(buttons).toEqual(["Keep the account", "Forget the account", "Give other instructions"]);
    expect(within(detail).getByTestId("decision-helper").textContent).toBe(
      "Choosing an option requests a revised plan. It does not approve coding.",
    );
    // Other decisions stay, once; nothing here approves coding.
    expect(within(detail).getAllByTestId("decision-dcn_other")).toHaveLength(1);
    expect(within(detail).queryByTestId("assessment-approval")).toBeNull();
    // The investigation is folded, its text still there, and below the question.
    const investigation = within(detail).getByTestId(
      "assessment-investigation",
    ) as HTMLDetailsElement;
    expect(investigation.open).toBe(false);
    expect(within(investigation).getByTestId("assessment-plan").textContent).toContain(
      "PIFI_BRIEF",
    );
    const all = [...detail.querySelectorAll("*")];
    expect(all.indexOf(within(detail).getByTestId("assessment-choice"))).toBeLessThan(
      all.indexOf(investigation),
    );
    // The composer waits behind "Give other instructions".
    expect(within(detail).queryByTestId("assessment-guidance")).toBeNull();
    const instructions = within(detail).getByRole("button", { name: "Give other instructions" });
    fireEvent.click(instructions);
    await within(detail).findByTestId("assessment-guidance");
    expect(instructions.getAttribute("aria-expanded")).toBe("true");
    expect(within(detail).getAllByTestId("decision-dcn_choice")).toHaveLength(1);
    expect(posts()).toHaveLength(0);
  });

  it("answers a choice through the decision, not the revision endpoint", async () => {
    serveAssessment({
      wki_1: assessment({ status: "blocked", decisionId: "dcn_choice", brief: choiceBrief }),
    });
    await row(
      { ...reviewItem(), decisions: [choiceDecision()] },
      review("choice", {}, { assessmentDisposition: "choice", decisionId: "dcn_choice" }),
    );
    fireEvent.click(await screen.findByTestId("decision-choice-option_1"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toBe("/api/decisions/dcn_choice/answer");
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({ choice: "option_1" });
  });

  it("falls back to the question as written, and the composer, when the choice is no longer open", async () => {
    serveAssessment({
      wki_1: assessment({ status: "blocked", decisionId: "dcn_choice", brief: choiceBrief }),
    });
    await row(reviewItem(), review("choice", {}, { assessmentDisposition: "choice" }));
    const question = await screen.findByTestId("assessment-question");
    expect(question.textContent).toContain("Which approach should the login page take?");
    expect(question.textContent).toContain("Recommended: Keep the account until sign out.");
    expect(screen.queryByTestId("assessment-choice")).toBeNull();
    expect(await screen.findByTestId("assessment-guidance")).toBeTruthy();
  });

  it("shows an older blocked plan's defaults, what is unresolved and one explicit request for a recommendation", async () => {
    serveAssessment({
      wki_1: assessment({
        status: "blocked",
        brief: {
          change: "Remember the last account.",
          defaults: "Keep it in local storage.",
          blockers: "Should signing out forget the account?",
          followUp: "",
        },
        plan: PLAN,
      }),
    });
    await row(reviewItem(), review("blocked"));
    const detail = await screen.findByTestId("assessment-detail");
    const defaults = await within(detail).findByTestId("assessment-defaults");
    expect(within(defaults).getByText("Proposed approach")).toBeTruthy();
    expect(defaults.textContent).toContain("Keep it in local storage.");
    expect(within(detail).getByLabelText("Still unresolved").textContent).toContain(
      "Should signing out forget the account?",
    );
    // Nothing is sent until you ask.
    expect(posts()).toHaveLength(0);
    fireEvent.click(within(detail).getByRole("button", { name: "Request a recommendation" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toBe("/api/automations/items/wki_1/revise");
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({
      runId: "run_1",
      decisionId: null,
      feedback:
        "Reassess this plan. Separate checks from decisions, recommend a path and ask one concrete question only if my judgment is required.",
    });
    expect(useToasts.getState().toasts.map((t) => t.message)).toContain("Plan revision queued");
    // The typed reply stays available beside it.
    expect(within(detail).getByTestId("assessment-guidance")).toBeTruthy();
  });

  it("shows what a plan waits for, and reassesses only when asked, from the run", async () => {
    serveAssessment({
      wki_1: assessment({
        status: "prepared",
        brief: {
          change: "Add the index.",
          defaults: "",
          blockers: "",
          followUp: "",
          verification: "Run the migration against staging.",
        },
      }),
    });
    const { EvidencePanel } = await import("../src/features/attention/AssessmentDetail");
    const evidenceItem = automationItem("wki_1", {
      state: "prepared",
      stage: "assess",
      taskId: "tsk_1",
      sessionId: "ses_1",
      assessmentDisposition: "verification",
      verification: "Run the migration against staging.",
    });
    render(
      <MemoryRouter>
        <EvidencePanel item={evidenceItem} />
      </MemoryRouter>,
    );
    const panel = await screen.findByTestId("change-evidence");
    expect(within(panel).getByText("Waiting for evidence")).toBeTruthy();
    expect(panel.textContent).toContain("Run the migration against staging.");
    const ask = await within(panel).findByRole("button", { name: "Reassess with evidence" });
    expect(within(panel).queryByTestId("assessment-guidance")).toBeNull();
    fireEvent.click(ask);
    const box = await within(panel).findByTestId("assessment-guidance");
    fireEvent.change(within(box).getByLabelText("Your guidance"), {
      target: { value: "Staging migration passed." },
    });
    fireEvent.click(within(box).getByRole("button", { name: "Queue reassessment" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toBe("/api/automations/items/wki_1/revise");
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({
      runId: "run_1",
      decisionId: null,
      feedback: "Staging migration passed.",
    });
  });

  it("makes up no approval when the decision is not attached (snoozed or missing)", async () => {
    serveAssessment({ wki_1: assessment({ status: "approval", decisionId: "dcn_gate" }) });
    await row(reviewItem(), review("approval", {}, { decisionId: "dcn_gate" }));
    await screen.findByRole("button", { name: "Request a revision" });
    expect(screen.queryByTestId("assessment-approval")).toBeNull();
    expect(screen.queryByTestId("decision-dcn_gate")).toBeNull();
  });

  it("leaves a plan-only item read-only", async () => {
    serveAssessment({ wki_1: assessment({ status: "prepared", plan: PLAN }) });
    await row(reviewItem(), review("prepared"));
    await screen.findByTestId("assessment-plan");
    expect(screen.getByTestId("assessment-status").textContent).toBe("Plan only");
    expect(screen.queryByTestId("assessment-guidance")).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request a revision" })).toBeNull();
  });

  it("falls back to the summary and the session when the plan text is gone", async () => {
    serveAssessment({ wki_1: assessment({ plan: null, brief: null }) });
    await row(reviewItem(), review("blocked"));
    await screen.findByTestId("assessment-guidance");
    expect(screen.getByText("The full assessment is in its session.")).toBeTruthy();
    expect(screen.getAllByText("Ready for review: the plan").length).toBeGreaterThan(0);
  });

  it("never shows an earlier selection's plan for a new one", async () => {
    let release: (r: Response) => void = () => {};
    fetcher.mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes("/items/wki_1/assessment"))
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      if (u.includes("/items/wki_2/assessment"))
        return Response.json({ assessment: assessment({ itemId: "wki_2", plan: "Second plan" }) });
      return Response.json({});
    });
    const { AttentionRow } = await import("../src/features/attention/index");
    const view = (r: ReviewState) => (
      <MemoryRouter>
        <AttentionRow item={reviewItem()} review={r} />
      </MemoryRouter>
    );
    const { rerender } = render(view(review("blocked")));
    expect(screen.getByText("Loading the plan…")).toBeTruthy();
    rerender(view(review("blocked", {}, { id: "wki_2" })));
    await screen.findByText("Second plan");
    await act(async () => {
      release(Response.json({ assessment: assessment({ plan: "First plan" }) }));
    });
    expect(screen.queryByText("First plan")).toBeNull();
    expect(screen.getByText("Second plan")).toBeTruthy();
  });

  it("shows the batch: one session started, eight queued, with why each waits", async () => {
    const grouped = (n: number) => ({
      phase: "grouped" as const,
      seedId: "wki_1",
      title: `Group ${n}`,
      reason: "Each issue is a separate change.",
      after: [],
    });
    const siblings = Array.from({ length: 8 }, (_, i) =>
      automationItem(`wki_${i + 2}`, {
        coordination: grouped(i + 2),
        waitReason: { code: "outside_hours", message: "Starts Wed 04:00" },
      }),
    );
    serveAssessment({ wki_1: assessment({ plan: PLAN }) });
    await row(
      reviewItem(),
      review("blocked", { siblings, capped: true }, { coordination: grouped(1) }),
    );
    const batch = await screen.findByTestId("assessment-batch");
    expect(within(batch).getByTestId("batch-counts").textContent).toBe(
      "9 issues · 9 changes · 1 session · 8 queued",
    );
    expect(within(batch).getByText("Showing recent items")).toBeTruthy();
    expect(within(batch).getByText("Each issue is a separate change.")).toBeTruthy();
    const members = within(batch).getAllByTestId("batch-member");
    expect(members).toHaveLength(9);
    expect(members[0]!.getAttribute("aria-current")).toBe("true");
    expect(within(members[0]!).getByRole("link").getAttribute("href")).toBe("/code/ses_1");
    expect(within(members[1]!).getByRole("link").getAttribute("href")).toBe("/automations/aut_1");
    expect(within(members[1]!).getByText("Starts Wed 04:00")).toBeTruthy();
    // The full batch is its own page, not the automation's settings.
    expect(
      within(batch).getByRole("link", { name: "Open the full batch" }).getAttribute("href"),
    ).toBe("/automations/batches/wki_1");
    // Narrow (unmeasured) panes fold the batch under the plan it belongs to.
    expect(batch.tagName).toBe("DETAILS");
    const all = [...document.querySelectorAll("*")];
    expect(all.indexOf(batch)).toBeGreaterThan(all.indexOf(screen.getByTestId("assessment-plan")));
  });

  it("leaves the batch to its pane when embedded, and sends guidance once for that request", async () => {
    const { AttentionRow } = await import("../src/features/attention/index");
    const grouped = {
      phase: "grouped" as const,
      seedId: "wki_1",
      title: "Group 1",
      reason: "Separate.",
      after: [],
    };
    const siblings = [
      automationItem("wki_1", { coordination: grouped, sessionId: "ses_1", taskId: "tsk_1" }),
      automationItem("wki_2", { coordination: { ...grouped, title: "Group 2" } }),
    ];
    serveAssessment({ wki_1: assessment({ plan: PLAN }) });
    const r = review("blocked", { siblings }, { coordination: grouped });
    render(
      <MemoryRouter>
        <AttentionRow item={reviewItem()} review={r} embedded />
      </MemoryRouter>,
    );
    const box = await screen.findByTestId("assessment-guidance");
    expect(screen.queryByTestId("assessment-batch")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the full batch" })).toBeNull();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST") return Response.json(automationItem("wki_1"));
      if (String(url).includes("/assessment"))
        return Response.json({ assessment: assessment({ plan: PLAN }) });
      return Response.json({});
    });
    fireEvent.change(within(box).getByLabelText("Your guidance"), {
      target: { value: "Use the existing store." },
    });
    fireEvent.click(within(box).getByRole("button", { name: "Queue reply" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toContain("/api/automations/items/wki_1/revise");
    // The batch's other change is not touched, and no approval is sent.
    expect(posts().some(([u]) => u.includes("wki_2") || u.includes("/api/decisions"))).toBe(false);
  });

  it("hides the batch for ungrouped work", async () => {
    serveAssessment({ wki_1: assessment({ plan: PLAN }) });
    await row(reviewItem(), review("blocked"));
    await screen.findByTestId("assessment-plan");
    expect(screen.queryByTestId("assessment-batch")).toBeNull();
  });
});
