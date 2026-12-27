// @vitest-environment happy-dom
import type { Panel, Session } from "@pifi/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeApi } from "../src/features/code/api";
import { Composer } from "../src/features/code/Composer";
import type { SessionContext } from "../src/features/code/hooks";
import { useSyncStore } from "../src/sync/store";
import { session } from "./fixtures";

const host = {
  id: "hst_1",
  name: "desk",
  connectivity: "connected",
  capabilities: { steer: true, followUp: true, terminal: true },
};

function context(s: Session, patch: Partial<SessionContext> = {}): SessionContext {
  return {
    session: s,
    host: host as never,
    hostName: "desk",
    link: "connected",
    project: undefined,
    workspace: undefined,
    run: null,
    task: undefined,
    control: "none",
    adapters: [],
    ...patch,
  };
}

function panel(sessionId: string, over: Partial<Panel>): Panel {
  return {
    sessionId,
    adapterId: "next",
    slot: "@slot/next",
    title: "Suggested command",
    node: { t: "text", text: "x" },
    webRenderer: false,
    mobileFallback: "x",
    updatedAt: "2026-01-01T00:00:00Z",
    ...over,
  } as Panel;
}

function Harness({
  ctx,
  onReviewTerminal,
}: {
  ctx: SessionContext;
  onReviewTerminal?: () => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <MemoryRouter>
      <Composer
        ctx={ctx}
        draft={draft}
        setDraft={setDraft}
        clearDraft={() => setDraft("")}
        mobile={false}
        {...(onReviewTerminal ? { onReviewTerminal } : {})}
      />
    </MemoryRouter>
  );
}

const box = () => screen.getByLabelText("Message to Pi") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

beforeEach(() => {
  useSyncStore.setState({ panels: {}, hosts: { hst_1: host as never } });
  vi.spyOn(codeApi, "prompt").mockResolvedValue({} as never);
  vi.spyOn(codeApi, "commands").mockResolvedValue({ commands: [] });
  vi.spyOn(codeApi, "takeover").mockResolvedValue({} as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Composer", () => {
  it("never lists a Pi terminal command, and says why one typed in full cannot be sent", () => {
    const controlled = { ...host, capabilities: { ...host.capabilities, sessionControls: true } };
    render(<Harness ctx={context(session("s_slash"), { host: controlled as never })} />);
    act(() => box().focus());
    type("/sett");
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^\/settings/ })).toBeNull();
    type("/settings");
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
    expect(screen.getByText(/\/settings is a Pi terminal command/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("has attach, text and one Send at rest", () => {
    render(<Harness ctx={context(session("s1"))} />);
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(screen.queryByTestId("steer-queue-toggle")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it.each([
    ["steer", "Steer"],
    ["followUp", "Queue message"],
  ])(
    "switches between steering and queueing, and one Send sends once as %s",
    async (mode, name) => {
      render(<Harness ctx={context(session(`s2_${mode}`, { runtime: "running" }))} />);
      type("now");
      const toggle = screen.getByRole("switch", { name: "Queue instead of steer" });
      const queued = () => toggle.getAttribute("aria-checked") === "true";
      // There and back, or there: moving the switch sends nothing.
      fireEvent.click(toggle);
      if (queued() !== (mode === "followUp")) fireEvent.click(toggle);
      expect(toggle.textContent).toBe(mode === "followUp" ? "Queue" : "Steer");
      expect(codeApi.prompt).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(codeApi.prompt).toHaveBeenCalledTimes(1));
      expect(codeApi.prompt).toHaveBeenCalledWith(
        `s2_${mode}`,
        expect.objectContaining({ text: "now", mode }),
      );
    },
  );

  it("keeps what was typed while the message was sending", async () => {
    let done = () => {};
    vi.mocked(codeApi.prompt).mockImplementation(
      () => new Promise((resolve) => (done = () => resolve({} as never))),
    );
    render(<Harness ctx={context(session("s3"))} />);
    type("first");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    type("second");
    await act(async () => done());
    expect(box().value).toBe("second");
  });

  it("asks to take over instead of offering to send under automation", async () => {
    render(<Harness ctx={context(session("s4"), { control: "automation" })} />);
    expect(screen.queryByTestId("send")).toBeNull();
    type("hello");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(codeApi.prompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await waitFor(() => expect(codeApi.takeover).toHaveBeenCalledWith("s4"));
  });

  it("says why it cannot send and shows no send button when the host is offline", () => {
    render(<Harness ctx={context(session("s5"), { link: "unreachable" })} />);
    expect(screen.getByTestId("composer-notice").textContent).toContain("desk is unreachable");
    expect(screen.queryByTestId("send")).toBeNull();
  });

  it("never sends an interactive shell command to chat", () => {
    render(<Harness ctx={context(session("s6"))} />);
    type("!i sudo make install");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(codeApi.prompt).not.toHaveBeenCalled();
    expect(screen.getByText(/run in Pi's terminal/)).toBeTruthy();
  });

  const offer = (sessionId: string) =>
    panel(sessionId, {
      contribution: {
        id: "suggestion",
        placement: "composer.suggestion",
        suggestion: { text: "!i sudo make \\\n  install", kind: "command" },
      },
    });

  it("reviews a shell offer in the terminal without putting it anywhere", () => {
    const review = vi.fn();
    useSyncStore.setState({ panels: { a: offer("s7") } });
    render(<Harness ctx={context(session("s7", { terminal: true }))} onReviewTerminal={review} />);
    const card = screen.getByTestId("suggestion-command");
    expect(card.textContent).toContain("sudo make \\\n  install");
    expect(card.textContent).toContain("desk");
    expect(card.textContent).not.toContain("!i");
    fireEvent.click(screen.getByRole("button", { name: "Review command" }));
    expect(review).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("");
    expect(codeApi.prompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("suggestion-command")).toBeNull();
  });

  it("offers only Copy and Dismiss for a session without a terminal", () => {
    useSyncStore.setState({ panels: { a: offer("s8") } });
    render(<Harness ctx={context(session("s8"))} onReviewTerminal={() => {}} />);
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review command" })).toBeNull();
  });

  it("does not offer a suggestion from before a reload", () => {
    useSyncStore.setState({ panels: { a: { ...offer("s9"), adapterGeneration: "g1" } } });
    render(<Harness ctx={context(session("s9", { adapterGeneration: "g2" }))} />);
    expect(screen.queryByTestId("suggestion-command")).toBeNull();
  });

  it("keeps trackers behind one summary and shows a warning once", () => {
    const tracker = (id: string, status: "ok" | "error") =>
      panel("s10", {
        slot: `@slot/${id}`,
        title: id,
        contribution: { id, placement: "composer.tracker", tracker: { status, detail: false } },
      });
    const s = session("s10");
    useSyncStore.setState({
      panels: { a: tracker("Quiet", "ok"), b: tracker("Broken", "error") },
    });
    render(<Harness ctx={context(s)} />);
    expect(screen.queryByText("Quiet")).toBeNull();
    expect(screen.getAllByText("Broken")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(screen.getByText("Quiet")).toBeTruthy();
    expect(screen.getAllByText("Broken")).toHaveLength(1);
  });
});
