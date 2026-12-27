// @vitest-environment happy-dom
import type { TranscriptItem } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { CodeContext } from "../src/features/code/context";
import { Transcript } from "../src/features/code/Transcript";
import { usePrefs } from "../src/prefs";
import { emptyTranscript, type StreamBuffer } from "../src/sync/reduce";
import { useSyncStore } from "../src/sync/store";

const sessionId = "ses_output";
const at = "2026-01-01T00:00:00Z";
const tool = (id: string, order: number, status: "ok" | "running" = "ok"): TranscriptItem => ({
  id,
  sessionId,
  at,
  order,
  kind: "tool",
  data: {
    toolCallId: id,
    name: "bash",
    status,
    args: { command: `echo ${id}` },
    summary: "",
    output:
      status === "ok"
        ? Array.from({ length: 20 }, (_, i) => `output line ${i + 1}`).join("\n")
        : "",
    startedAt: at,
    durationMs: status === "ok" ? 1000 : null,
    card: null,
    adapterId: null,
  },
});
const initial: TranscriptItem[] = [
  { id: "prompt", sessionId, at, order: 1, kind: "user", data: { text: "Check output" } },
  tool("first", 2),
  { id: "reply", sessionId, at, order: 3, kind: "assistant", data: { text: "Finished." } },
];
const setItems = (items: TranscriptItem[]) =>
  useSyncStore.setState({
    transcripts: { [sessionId]: { ...emptyTranscript(), loaded: true, items } },
  });
const view = (expandedOutput: boolean) => (
  <MemoryRouter>
    <CodeContext.Provider value={{ mobile: true }}>
      <Transcript
        sessionId={sessionId}
        interactionReadOnly={null}
        focusInteractionId={null}
        expandedOutput={expandedOutput}
      />
    </CodeContext.Provider>
  </MemoryRouter>
);

afterEach(() => {
  cleanup();
  usePrefs.setState({ transcriptDetail: "normal" });
  useSyncStore.setState({ transcripts: {}, streaming: {} });
});

describe("session output mode", () => {
  it.each(["normal", "summary", "detailed"] as const)(
    "restores the %s preference after collapse",
    (transcriptDetail) => {
      usePrefs.setState({ transcriptDetail });
      setItems(initial);
      const { rerender } = render(view(false));
      expect(!!screen.queryByTestId("work-row")).toBe(transcriptDetail !== "detailed");
      rerender(view(true));
      expect(screen.queryByTestId("work-row")).toBeNull();
      expect(screen.getByTestId("tool-row").querySelector("pre")).not.toBeNull();
      rerender(view(false));
      expect(!!screen.queryByTestId("work-row")).toBe(transcriptDetail !== "detailed");
      expect(screen.queryByTestId("tool-row")?.querySelector("pre") ?? null).toBeNull();
      expect(usePrefs.getState().transcriptDetail).toBe(transcriptDetail);
    },
  );

  it("keeps a failure in the conversation and folds the calls around it, in every mode change", () => {
    const failed = tool("bad", 3) as TranscriptItem & { kind: "tool" };
    failed.data.status = "error";
    setItems([
      initial[0]!,
      tool("first", 2),
      failed,
      { id: "reply", sessionId, at, order: 4, kind: "assistant", data: { text: "Finished." } },
    ]);
    const failure = () =>
      screen
        .getAllByTestId("tool-row")
        .filter((row) => row.dataset.status === "error" && !row.closest("details"));
    const { rerender } = render(view(false));
    const work = screen.getByTestId("work-row");
    expect(work.textContent).toContain("ran 1 command");
    expect(within(work).getAllByTestId("tool-row")).toHaveLength(1);
    expect(failure()).toHaveLength(1);
    expect(failure()[0]!.querySelector("pre")).toBeNull();
    rerender(view(true));
    expect(screen.queryByTestId("work-row")).toBeNull();
    expect(failure()[0]!.querySelector("pre")).not.toBeNull();
    rerender(view(false));
    expect(screen.getByTestId("work-row").hasAttribute("open")).toBe(false);
    expect(failure()).toHaveLength(1);
    expect(failure()[0]!.querySelector("pre")).toBeNull();
  });

  it.each(["failure", "card"] as const)("draws no empty fold for a turn with only a %s", (kind) => {
    const only = tool("only", 3) as TranscriptItem & { kind: "tool" };
    if (kind === "failure") only.data.status = "error";
    else only.data.card = { t: "text", text: "An artifact" };
    setItems([
      initial[0]!,
      { id: "interim", sessionId, at, order: 2, kind: "assistant", data: { text: "Checking." } },
      only,
      { id: "reply", sessionId, at, order: 4, kind: "assistant", data: { text: "Finished." } },
    ]);
    render(view(false));
    expect(screen.queryByTestId("work-row")).toBeNull();
    expect(screen.getAllByTestId("tool-row")).toHaveLength(1);
    expect(screen.getByText("Checking.")).toBeTruthy();
  });

  it("bounds inline output, respects manual disclosure while streaming and expands newly loaded rows", () => {
    usePrefs.setState({ transcriptDetail: "detailed" });
    setItems(initial);
    const { rerender } = render(view(true));
    const first = screen.getByTestId("tool-row");
    expect(first.textContent).not.toContain("output line 1\n");
    fireEvent.click(within(first).getByRole("button", { name: "Show full output" }));
    expect(first.textContent).toContain("output line 1\n");
    fireEvent.click(within(first).getByRole("button", { name: "Show less" }));
    expect(first.textContent).not.toContain("output line 1\n");

    act(() => setItems([tool("older", 0), ...initial, tool("live", 4, "running")]));
    const [older, , live] = screen.getAllByTestId("tool-row");
    expect(older.querySelector("pre")).not.toBeNull();
    const toggle = within(live).getAllByRole("button")[0];
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    const stream: StreamBuffer = {
      sessionId,
      itemId: "live",
      order: 4,
      text: "",
      thinking: "",
      toolArgs: "",
      toolOutput: "new live result",
    };
    act(() => useSyncStore.setState({ streaming: { live: stream } }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(live.textContent).not.toContain("new live result");
    rerender(view(false));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    rerender(view(true));
    expect(within(live).getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("true");
    expect(live.textContent).toContain("new live result");
  });
});
