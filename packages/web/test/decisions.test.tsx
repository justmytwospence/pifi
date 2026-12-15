// @vitest-environment happy-dom
import type { DecisionRequest } from "@pifi/protocol";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecisionCard } from "../src/features/decisions/DecisionCard";
import {
  answerDecision,
  refreshDecisions,
  resetDecisions,
  useOpenDecisions,
} from "../src/features/decisions/useDecisions";

const iso = "2026-11-02T10:00:00.000Z";

function decision(patch: Partial<DecisionRequest> = {}): DecisionRequest {
  return {
    id: "dec_1",
    requester: { kind: "some_tool", id: "tool-7" },
    projectId: null,
    title: "Deploy the thing?",
    body: "First line.\nSecond line.",
    evidence: [
      { label: "Report", value: "Open report", url: "https://example.com/r?x=1" },
      { label: "Task", value: "Task 12", url: "/tasks/12" },
      { label: "Size", value: "3 files", url: null },
    ],
    choices: [
      { id: "later", kind: "snooze", label: "Later", description: null },
      { id: "ship", kind: "custom", label: "Ship it", description: "Deploys now" },
      { id: "no", kind: "skip", label: "No thanks", description: null },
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

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  // The reload after an answer.
  fetcher.mockImplementation(async (url) =>
    String(url).startsWith("/api/decisions?")
      ? Response.json({ decisions: [] })
      : Response.json(decision({ state: "answered" })),
  );
});
afterEach(() => {
  cleanup();
  resetDecisions();
  vi.unstubAllGlobals();
});

const show = (d: DecisionRequest, props: Partial<React.ComponentProps<typeof DecisionCard>> = {}) =>
  render(
    <MemoryRouter>
      <DecisionCard decision={d} {...props} />
    </MemoryRouter>,
  );

const answerCalls = () =>
  fetcher.mock.calls.filter(([url]) => String(url).endsWith("/answer")) as [string, RequestInit][];

describe("DecisionCard", () => {
  it("renders any requester's title, body, evidence and choices in order", () => {
    show(decision());
    const root = screen.getByTestId("decision-dec_1");
    expect(root.querySelector("h3")?.textContent).toBe("Deploy the thing?");
    expect(root.textContent).toContain("First line.\nSecond line.");
    const external = screen.getByRole("link", { name: "Open report" });
    expect(external.getAttribute("href")).toBe("https://example.com/r?x=1");
    expect(external.getAttribute("target")).toBe("_blank");
    expect(external.getAttribute("rel")).toContain("noopener");
    const inApp = screen.getByRole("link", { name: "Task 12" });
    expect(inApp.getAttribute("href")).toBe("/tasks/12");
    expect(inApp.getAttribute("target")).toBeNull();
    expect(screen.getByText("3 files").closest("a")).toBeNull();
    const buttons = [...root.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Later", "Ship it", "No thanks"]);
    expect(screen.getByTestId("decision-choice-ship").getAttribute("title")).toBe("Deploys now");
  });

  it("links only http(s) URLs and in-app paths, and shows anything else as text", () => {
    show(
      decision({
        evidence: [
          { label: "A", value: "backslash", url: "/\\evil.example" },
          { label: "B", value: "protocol-relative", url: "//evil.example" },
          { label: "C", value: "script", url: "javascript:alert(1)" },
          { label: "D", value: "root", url: "/" },
          { label: "E", value: "session", url: "/sessions/s1" },
        ],
      }),
    );
    for (const text of ["backslash", "protocol-relative", "script", "root"])
      expect(screen.getByText(text).closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "session" }).getAttribute("href")).toBe("/sessions/s1");
  });

  it("omits the title when compact", () => {
    show(decision(), { compact: true });
    expect(screen.queryByText("Deploy the thing?")).toBeNull();
  });

  it("shows what answering does and a further way out beside the choices", () => {
    const onClick = vi.fn();
    show(decision(), {
      helper: "Choosing an option requests a revised plan. It does not approve coding.",
      secondary: { label: "Give other instructions", expanded: false, onClick },
    });
    expect(screen.getByTestId("decision-helper").textContent).toBe(
      "Choosing an option requests a revised plan. It does not approve coding.",
    );
    const other = screen.getByRole("button", { name: "Give other instructions" });
    expect(other.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(other);
    expect(onClick).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("adds neither a helper nor a further way out unless asked", () => {
    show(decision());
    expect(screen.queryByTestId("decision-helper")).toBeNull();
    expect(screen.queryByTestId("decision-secondary")).toBeNull();
  });

  it("shows when a snooze runs until, and still offers the choices", () => {
    show(decision({ snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() }));
    expect(screen.getByText(/^Snoozed until /)).toBeTruthy();
    expect(screen.getByTestId("decision-choice-ship")).toBeTruthy();
  });

  it("posts a plain choice", async () => {
    const onAnswered = vi.fn();
    show(decision(), { onAnswered });
    fireEvent.click(screen.getByTestId("decision-choice-ship"));
    await waitFor(() => expect(onAnswered).toHaveBeenCalled());
    const [[url, init]] = answerCalls();
    expect(url).toBe("/api/decisions/dec_1/answer");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ choice: "ship" });
  });

  it("asks for a duration before snoozing", async () => {
    show(decision());
    fireEvent.click(screen.getByTestId("decision-choice-later"));
    expect(answerCalls()).toHaveLength(0);
    expect(
      [...screen.getByRole("group").querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["1 hour", "4 hours", "Tomorrow", "3 days", "Cancel"]);
    fireEvent.click(screen.getByText("Tomorrow"));
    await waitFor(() => expect(answerCalls()).toHaveLength(1));
    expect(JSON.parse(String(answerCalls()[0]![1].body))).toEqual({ choice: "later", hours: 24 });
  });

  it("shows a failure inline", async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith("/answer")
        ? Response.json({ error: { code: "internal", message: "Boom" } }, { status: 500 })
        : Response.json({ decisions: [] }),
    );
    show(decision());
    fireEvent.click(screen.getByTestId("decision-choice-no"));
    expect((await screen.findByRole("alert")).textContent).toBe("Boom");
    expect((screen.getByTestId("decision-choice-no") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("useOpenDecisions after an answer", () => {
  /** Lists answer `open` until released; later lists answer `after`. */
  function slowPoll(after: () => DecisionRequest[]) {
    const gate: { release: (() => void) | null } = { release: null };
    let polls = 0;
    fetcher.mockImplementation(async (_url, init) => {
      if (init?.method === "POST") return Response.json(decision({ state: "answered" }));
      polls++;
      if (polls === 2) {
        await new Promise<void>((r) => {
          gate.release = r;
        });
        return Response.json({ decisions: [decision()] });
      }
      return Response.json({ decisions: polls === 1 ? [decision()] : after() });
    });
    return gate;
  }

  it("drops a poll that was in flight when the answer landed", async () => {
    const gate = slowPoll(() => []);
    const { result } = renderHook(() => useOpenDecisions());
    await waitFor(() => expect(result.current.decisions).toHaveLength(1));
    const slow = refreshDecisions();
    await waitFor(() => expect(gate.release).not.toBeNull());
    await act(async () => {
      await answerDecision("dec_1", { choice: "ship" });
    });
    expect(result.current.decisions).toHaveLength(0);
    await act(async () => {
      gate.release?.();
      await slow;
    });
    expect(result.current.decisions).toHaveLength(0);
    // The answer reloaded with a request of its own instead of waiting on the stale one.
    expect(
      fetcher.mock.calls.filter(([u]) => String(u).startsWith("/api/decisions?")),
    ).toHaveLength(3);
  });

  it("keeps an answered request hidden while a later list still has it open", async () => {
    // What each list answers, in order: before the answer, a lagging read, then gone.
    const lists = [[decision()], [decision()], [], [decision()]];
    fetcher.mockImplementation(async (_url, init) =>
      init?.method === "POST"
        ? Response.json(decision({ state: "answered" }))
        : Response.json({ decisions: lists.shift() ?? [] }),
    );
    const { result } = renderHook(() => useOpenDecisions());
    await waitFor(() => expect(result.current.decisions).toHaveLength(1));
    await act(async () => {
      await answerDecision("dec_1", { choice: "ship" });
      await refreshDecisions();
    });
    // The lagging read, after the answer, still lists it open: it stays hidden.
    expect(lists).toHaveLength(2);
    expect(result.current.decisions).toHaveLength(0);
    await act(async () => {
      await refreshDecisions();
    });
    expect(result.current.decisions).toHaveLength(0);
    // Once a list no longer had it, it is not held back any more.
    await act(async () => {
      await refreshDecisions();
    });
    expect(result.current.decisions).toHaveLength(1);
  });

  it("hides a request answered elsewhere (409) and reloads past a stale poll", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    let polls = 0;
    fetcher.mockImplementation(async (_url, init) => {
      if (init?.method === "POST")
        return Response.json(
          { error: { code: "conflict", message: "Already answered" } },
          { status: 409 },
        );
      polls++;
      if (polls === 2) {
        await new Promise<void>((r) => {
          gate.release = r;
        });
        return Response.json({ decisions: [decision()] });
      }
      return Response.json({ decisions: polls === 1 ? [decision()] : [] });
    });
    const { result } = renderHook(() => useOpenDecisions());
    await waitFor(() => expect(result.current.decisions).toHaveLength(1));
    const slow = refreshDecisions();
    await waitFor(() => expect(gate.release).not.toBeNull());
    await act(async () => {
      await answerDecision("dec_1", { choice: "ship" }).catch(() => {});
    });
    await act(async () => {
      gate.release?.();
      await slow;
    });
    expect(result.current.decisions).toHaveLength(0);
  });
});
