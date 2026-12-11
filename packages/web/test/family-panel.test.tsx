// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeApi } from "../src/features/code/api";
import { WAITING_PILL } from "../src/features/code/ConversationHeader";
import { FamilyPanel } from "../src/features/families/FamilyPanel";
import { hasFamily, peekLines, replyModes } from "../src/features/families/panelModel";
import { setFamiliesForTest } from "../src/features/families/useFamilies";
import type { SyncStore } from "../src/sync/store";
import { attention, session } from "./fixtures";

const mock = vi.hoisted(() => ({ state: {} as SyncStore }));

vi.mock("../src/sync/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/store")>()),
  useSyncStore: (selector: (state: SyncStore) => unknown) => selector(mock.state),
}));
vi.mock("../src/features/families/api", () => ({
  getFamilies: vi.fn(async () => ({ waits: [], outcomes: [] })),
  getReturnedReply: vi.fn(),
}));

const parent = session("ses_parent", { title: "Orchestrator" });
const started = { kind: "session", sessionId: "ses_parent" } as const;
const one = session("ses_one", {
  title: "Write tests",
  startedBy: started,
  runtime: "idle",
  lastAssistantText: "l1\nl2\nl3\nl4\nl5\nl6",
  createdAt: "2026-01-01T00:00:01Z",
});
const two = session("ses_two", {
  title: "Fix bug",
  startedBy: started,
  runtime: "running",
  lastAssistantText: null,
  createdAt: "2026-01-01T00:00:02Z",
});

beforeEach(() => {
  mock.state = {
    sessions: { ses_parent: parent, ses_one: one, ses_two: two },
    hosts: {},
    attention: {},
    interactions: {},
  } as unknown as SyncStore;
  setFamiliesForTest({
    waits: [
      {
        id: "wat_1",
        sessionId: "ses_two",
        subscriberSessionId: "ses_parent",
        trigger: "launch",
        messageId: null,
        gate: "none",
        gateRounds: 0,
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    outcomes: [],
  });
  vi.spyOn(codeApi, "prompt").mockResolvedValue({} as never);
  vi.spyOn(codeApi, "stop").mockResolvedValue({} as never);
  vi.spyOn(codeApi, "clearQueue").mockResolvedValue({ steering: [], followUp: [] } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const panel = (s = parent) =>
  render(
    <MemoryRouter>
      <FamilyPanel session={s} />
    </MemoryRouter>,
  );
const block = (id: string) =>
  within(document.querySelector(`[data-session-id="${id}"]`) as HTMLElement);

describe("FamilyPanel", () => {
  it("lists the started sessions and marks the awaited one", () => {
    panel();
    expect(screen.getAllByTestId("family-child")).toHaveLength(2);
    expect(block("ses_one").queryByText("awaited")).toBeNull();
    expect(block("ses_two").getByText("awaited")).toBeTruthy();
    expect(block("ses_one").getByRole("link", { name: "Write tests" }).getAttribute("href")).toBe(
      "/code/ses_one",
    );
    expect(block("ses_two").getByText("No output yet")).toBeTruthy();
  });

  it("peeks at four lines and expands to the whole output", () => {
    panel();
    const peek = block("ses_one").getByTestId("child-peek");
    expect(peek.textContent).toBe("l1\nl2\nl3\nl4");
    fireEvent.click(block("ses_one").getByText("Show all"));
    expect(block("ses_one").getByTestId("child-peek").textContent).toContain("l6");
  });

  it("flags a child that needs input", () => {
    mock.state.attention = {
      a: attention("a", { sessionId: "ses_one", reason: "needs_input", state: "open" }),
    } as never;
    panel();
    expect(block("ses_one").getByText("Needs your input")).toBeTruthy();
    expect(block("ses_two").queryByText("Needs your input")).toBeNull();
  });

  it("sends the typed text to that child as a prompt when it is idle", async () => {
    panel();
    const box = block("ses_one").getByLabelText("Reply to Write tests");
    fireEvent.change(box, { target: { value: "  use vitest " } });
    fireEvent.click(block("ses_one").getByRole("button", { name: "Send" }));
    await waitFor(() => expect(codeApi.prompt).toHaveBeenCalledTimes(1));
    expect(codeApi.prompt).toHaveBeenCalledWith(
      "ses_one",
      expect.objectContaining({ text: "use vitest", mode: "prompt" }),
    );
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));
    expect(block("ses_one").queryByRole("button", { name: "Queue" })).toBeNull();
  });

  it("steers or queues a working child and can interrupt it", async () => {
    mock.state.hosts = { hst_1: { capabilities: { steer: true, followUp: true } } } as never;
    panel();
    const b = block("ses_two");
    fireEvent.change(b.getByLabelText("Reply to Fix bug"), { target: { value: "now" } });
    fireEvent.click(b.getByRole("button", { name: "Queue" }));
    await waitFor(() => expect(codeApi.prompt).toHaveBeenCalled());
    expect(codeApi.prompt).toHaveBeenLastCalledWith(
      "ses_two",
      expect.objectContaining({ mode: "followUp" }),
    );
    fireEvent.change(b.getByLabelText("Reply to Fix bug"), { target: { value: "again" } });
    fireEvent.click(b.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(codeApi.prompt).toHaveBeenCalledTimes(2));
    expect(codeApi.prompt).toHaveBeenLastCalledWith(
      "ses_two",
      expect.objectContaining({ mode: "steer" }),
    );
    fireEvent.click(b.getByRole("button", { name: "Interrupt" }));
    await waitFor(() => expect(codeApi.stop).toHaveBeenCalledWith("ses_two"));
    expect(block("ses_one").queryByRole("button", { name: "Interrupt" })).toBeNull();
  });

  it("blocks a reply its own composer would block, and says why", () => {
    mock.state.hosts = {
      hst_1: { name: "nuc", connectivity: "reconnecting", capabilities: {} },
    } as never;
    mock.state.sessions = {
      ...mock.state.sessions,
      ses_two: { ...two, runtime: "idle", compacting: true },
    } as never;
    panel();
    expect(block("ses_one").getByTestId("child-reply-blocked").textContent).toBe(
      "Host offline: nuc is reconnecting",
    );
    const box = block("ses_one").getByLabelText("Reply to Write tests") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(
      (block("ses_one").getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    mock.state.hosts = { hst_1: { name: "nuc", connectivity: "connected" } } as never;
    cleanup();
    panel();
    expect(block("ses_one").queryByTestId("child-reply-blocked")).toBeNull();
    expect(block("ses_two").getByTestId("child-reply-blocked").textContent).toContain(
      "Compacting context",
    );
  });

  it("shows the error and keeps the text when sending fails", async () => {
    vi.mocked(codeApi.prompt).mockRejectedValue(new Error("host offline"));
    panel();
    const box = block("ses_one").getByLabelText("Reply to Write tests") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.click(block("ses_one").getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("host offline"));
    expect(box.value).toBe("hello");
  });

  it("names the starter and whether it waits for this session", () => {
    panel(two);
    const text = screen.getByTestId("family-panel").textContent;
    expect(text).toContain("Started by");
    expect(screen.getByRole("link", { name: "Orchestrator" }).getAttribute("href")).toBe(
      "/code/ses_parent",
    );
    expect(text).toContain("It is waiting for this session's reply.");
    cleanup();
    panel(one);
    expect(screen.getByTestId("family-panel").textContent).not.toContain("waiting for this");
  });
});

describe("family panel model", () => {
  it("has a family only with a starter or started sessions", () => {
    const sessions = { ses_parent: parent, ses_one: one, ses_lone: session("ses_lone") };
    expect(hasFamily(sessions, "ses_parent")).toBe(true);
    expect(hasFamily(sessions, "ses_one")).toBe(true);
    expect(hasFamily(sessions, "ses_lone")).toBe(false);
    const archived = {
      ses_parent: parent,
      ses_one: { ...one, archivedAt: "2026-01-02T00:00:00Z" },
    };
    expect(hasFamily(archived, "ses_parent")).toBe(false);
  });
  it("maps the buttons like the composer", () => {
    expect(replyModes({ prompt: true, steer: false, followUp: false })).toEqual({
      send: "prompt",
      queue: null,
    });
    expect(replyModes({ prompt: false, steer: true, followUp: true })).toEqual({
      send: "steer",
      queue: "followUp",
    });
    expect(replyModes({ prompt: false, steer: false, followUp: true })).toEqual({
      send: "followUp",
      queue: null,
    });
    expect(replyModes({ prompt: false, steer: false, followUp: false })).toEqual({
      send: null,
      queue: null,
    });
  });
  it("cuts a peek at the line limit", () => {
    expect(peekLines("a\nb\nc", 4)).toEqual({ head: "a\nb\nc", more: false });
    expect(peekLines("a\nb\nc\n", 2)).toEqual({ head: "a\nb", more: true });
  });
});

describe("conversation header", () => {
  it("cuts a long title in the Waiting on pill instead of widening the row", () => {
    expect(WAITING_PILL.split(" ")).toEqual(expect.arrayContaining(["max-w-48", "truncate"]));
  });
});
