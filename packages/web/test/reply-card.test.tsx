// @vitest-environment happy-dom
import type { SessionOutcomeSnapshot } from "@pifi/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFamilies, getReturnedReply } from "../src/features/families/api";
import { NO_FAMILIES } from "../src/features/families/model";
import {
  RETRY_AFTER_MS,
  ReplyCard,
  resetReplyCacheForTest,
} from "../src/features/families/ReplyCard";
import { evidenceChips, outcomeWords } from "../src/features/families/replyModel";
import { setFamiliesForTest } from "../src/features/families/useFamilies";

vi.mock("../src/features/families/api", () => ({
  getFamilies: vi.fn(async () => ({ waits: [], outcomes: [] })),
  getReturnedReply: vi.fn(),
}));

const ID = "out_0a1b2c3d-0000-0000-0000-000000000001";
const NOTICE = `[PiFi session reply ${ID}]\nSession: Fix login (ses_child) on branch fix-login\nOutcome: Replied`;

function snapshot(patch: Partial<SessionOutcomeSnapshot> = {}): SessionOutcomeSnapshot {
  return {
    version: 1,
    outcomeId: ID,
    subscriptionId: "sub_1",
    sessionId: "ses_child",
    projectId: "prj_1",
    title: "Fix login",
    trigger: "launch",
    messageId: null,
    outcome: "replied",
    detail: null,
    occurredAt: "2026-01-01T00:00:00Z",
    lastReply: "I fixed the **login** redirect.",
    lastReplyTruncated: false,
    evidence: {
      branch: "fix-login",
      dirty: true,
      changedFiles: 3,
      unmerged: true,
      ahead: 2,
      behind: 0,
      pullRequest: {
        number: 42,
        url: "https://github.com/o/r/pull/42",
        state: "OPEN",
        isDraft: false,
        checks: { pass: 4, fail: 1, pending: 2 },
      },
      needsInput: false,
      openPermissionRequestIds: [],
      checks: null,
      gateRounds: 0,
    },
    ...patch,
  };
}

function renderCard() {
  return render(
    <MemoryRouter>
      <ReplyCard outcomeId={ID} text={NOTICE} sessionId="ses_parent" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetReplyCacheForTest();
  setFamiliesForTest(NO_FAMILIES);
  vi.mocked(getReturnedReply).mockReset();
  vi.mocked(getFamilies).mockResolvedValue(NO_FAMILIES);
});
afterEach(cleanup);

describe("ReplyCard", () => {
  it("shows the title, outcome, evidence chips and reply text of a known reply", () => {
    setFamiliesForTest({
      waits: [],
      outcomes: [{ subscriberSessionId: "ses_parent", snapshot: snapshot() }],
    });
    renderCard();
    const card = screen.getByTestId("reply-card");
    const link = screen.getByRole("link", { name: "Fix login" });
    expect(link.getAttribute("href")).toBe("/code/ses_child");
    expect(card.textContent).toContain("replied");
    expect(card.textContent).toContain("to the task it was started with");
    expect(card.textContent).toContain("uncommitted changes in 3 files");
    expect(card.textContent).toContain("commits not in its base");
    expect(card.textContent).toContain("2 ahead, 0 behind");
    const pr = screen.getByRole("link", { name: /PR #42 open/ });
    expect(pr.getAttribute("href")).toBe("https://github.com/o/r/pull/42");
    expect(pr.textContent).toContain("4 passed, 1 failed, 2 pending");
    expect(card.textContent).toContain("I fixed the login redirect.");
    expect(getReturnedReply).not.toHaveBeenCalled();
  });

  it("shows a listed preview, then the whole reply fetched by id", async () => {
    const families = {
      waits: [],
      outcomes: [
        {
          subscriberSessionId: "ses_parent",
          snapshot: snapshot({ lastReply: "The start of it…" }),
          replyPreview: true,
        },
      ],
    };
    setFamiliesForTest(families);
    vi.mocked(getFamilies).mockResolvedValue(families);
    vi.mocked(getReturnedReply).mockResolvedValue({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot({ lastReply: "The start of it, and the whole conclusion." }),
    });
    renderCard();
    expect(screen.getByTestId("reply-card").textContent).toContain("The start of it…");
    await waitFor(() =>
      expect(screen.getByTestId("reply-card").textContent).toContain("the whole conclusion"),
    );
    expect(getReturnedReply).toHaveBeenCalledWith(ID);
  });

  it("says a preview is only the start, and retries a whole reply that failed to load", async () => {
    const families = {
      waits: [],
      outcomes: [
        {
          subscriberSessionId: "ses_parent",
          snapshot: snapshot({ lastReply: "The start of it\u2026" }),
          replyPreview: true,
        },
      ],
    };
    setFamiliesForTest(families);
    vi.mocked(getFamilies).mockResolvedValue(families);
    vi.mocked(getReturnedReply).mockRejectedValueOnce(new Error("offline"));
    renderCard();
    await waitFor(() =>
      expect(screen.getByTestId("reply-preview").textContent).toContain("did not load"),
    );
    expect(screen.getByTestId("reply-card").textContent).toContain("The start of it");
    vi.mocked(getReturnedReply).mockResolvedValueOnce({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot({ lastReply: "The start of it, and the whole conclusion." }),
    });
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() =>
      expect(screen.getByTestId("reply-card").textContent).toContain("the whole conclusion"),
    );
    expect(screen.queryByTestId("reply-preview")).toBeNull();
    expect(getReturnedReply).toHaveBeenCalledTimes(2);
  });

  it("tries a failed reply again once a while has passed, not on every render", async () => {
    vi.mocked(getReturnedReply).mockRejectedValueOnce(new Error("offline"));
    const first = renderCard();
    await waitFor(() => expect(getReturnedReply).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(first.container.textContent).toContain("[PiFi session reply"));
    first.unmount();
    renderCard().unmount();
    expect(getReturnedReply).toHaveBeenCalledTimes(1);
    vi.mocked(getReturnedReply).mockResolvedValueOnce({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot(),
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + RETRY_AFTER_MS + 1);
    try {
      renderCard();
      await waitFor(() => expect(screen.getByTestId("reply-card")).toBeTruthy());
      expect(getReturnedReply).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it("fetches a reply that is not among the newest", async () => {
    vi.mocked(getReturnedReply).mockResolvedValue({
      subscriberSessionId: "ses_parent",
      snapshot: snapshot({ outcome: "failed", detail: "host lost" }),
    });
    renderCard();
    expect(screen.queryByTestId("reply-card")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("reply-card")).toBeTruthy());
    expect(screen.getByTestId("reply-card").textContent).toContain("failed: host lost");
    expect(getReturnedReply).toHaveBeenCalledWith(ID);
  });

  it("keeps the original notice text when the reply cannot be loaded", async () => {
    vi.mocked(getReturnedReply).mockRejectedValue(new Error("404"));
    const { container } = renderCard();
    await waitFor(() => expect(getReturnedReply).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("reply-card")).toBeNull();
    expect(container.textContent).toContain(`[PiFi session reply ${ID}]`);
  });

  it("folds a long reply behind Show more and notes a truncated one", () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n\n");
    setFamiliesForTest({
      waits: [],
      outcomes: [
        {
          subscriberSessionId: "ses_parent",
          snapshot: snapshot({ lastReply: long, lastReplyTruncated: true }),
        },
      ],
    });
    renderCard();
    expect(
      screen.getByText("Only the end of a long reply is shown.", { exact: false }),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Show more"));
    expect(screen.getByText("Show less")).toBeTruthy();
  });

  it("lists the failing gate checks with their output", () => {
    const failing = snapshot({
      evidence: {
        ...snapshot().evidence,
        pullRequest: null,
        checks: [
          { command: "pnpm test", exitCode: 1, outputTail: "2 tests failed" },
          { command: "pnpm lint", exitCode: 0, outputTail: "" },
        ],
        gateRounds: 2,
      },
    });
    setFamiliesForTest({
      waits: [],
      outcomes: [{ subscriberSessionId: "ses_parent", snapshot: failing }],
    });
    renderCard();
    const card = screen.getByTestId("reply-card");
    expect(card.textContent).toContain("1 of 2 checks failed after 2 fix rounds");
    expect(card.textContent).toContain("pnpm test");
    expect(card.textContent).toContain("2 tests failed");
  });
});

describe("reply model", () => {
  it("says each outcome in words", () => {
    expect(outcomeWords({ outcome: "aborted", detail: null }).text).toBe(
      "was interrupted before it finished",
    );
    expect(outcomeWords({ outcome: "ended", detail: "closed" })).toEqual({
      text: "ended without replying",
      detail: "closed",
    });
  });

  it("shows only the chips that apply", () => {
    const clean = {
      ...snapshot().evidence,
      dirty: false,
      unmerged: null,
      ahead: 0,
      behind: 0,
      pullRequest: null,
    };
    expect(evidenceChips(clean).map((c) => c.text)).toEqual(["clean tree"]);
    // A removed worktree's last known state is not reported as clean.
    expect(evidenceChips({ ...clean, worktreeMissing: true }).map((c) => c.text)).toEqual([
      "worktree missing",
    ]);
    const gated = {
      ...clean,
      dirty: null,
      needsInput: true,
      checks: [{ command: "x", exitCode: 0, outputTail: "" }],
    };
    expect(evidenceChips(gated).map((c) => c.text)).toEqual([
      "waiting for input",
      "checks passed (1)",
    ]);
  });
});
