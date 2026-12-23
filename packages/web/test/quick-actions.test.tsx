// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  tools: vi.fn(),
  actions: vi.fn(),
  startAction: vi.fn(),
  actionStatus: vi.fn(),
  cancelAction: vi.fn(),
  prompt: vi.fn(),
}));
vi.mock("../src/features/code/api", () => ({ codeApi: api }));

import type { SessionContext } from "../src/features/code/hooks";
import { QuickActions } from "../src/features/code/QuickActions";
import { ApiClientError } from "../src/sync/api";
import { session } from "./fixtures";

const ctx = {
  session: session("ses_1", { workspaceId: "wsp_1" }),
  link: "connected",
  hostName: "nuc",
  project: { id: "prj_1", name: "Atlas" },
  workspace: { id: "wsp_1", hostId: "hst_1", path: "/r/.worktrees/login", branch: "login" },
} as unknown as SessionContext;
const action = (digest: string) => ({
  id: "tests",
  label: "Tests",
  command: "pnpm test --run",
  timeoutSeconds: 600,
  digest: digest.repeat(64),
});
const list = (digest = "a", latest: unknown = null) => ({
  actions: [action(digest)],
  latest,
  problem: null,
});
const run = (over: Record<string, unknown> = {}) => ({
  runId: "r1",
  id: "tests",
  state: "running",
  startedAt: Date.now() - 5000,
  endedAt: null,
  exitCode: null,
  tail: "",
  ...over,
});
const dialog = () => screen.getByRole("dialog");
const confirm = () => fireEvent.click(within(dialog()).getByRole("button", { name: "Run" }));
const review = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Run Tests" }));
  return screen.findByRole("dialog");
};

beforeEach(() => {
  vi.clearAllMocks();
  api.tools.mockResolvedValue({ search: true, edit: true, actions: true });
  api.actions.mockResolvedValue(list());
  api.startAction.mockResolvedValue({ runId: "r1" });
  api.actionStatus.mockResolvedValue(run());
  api.cancelAction.mockResolvedValue(run());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("QuickActions", () => {
  it("shows exactly what runs and where, and runs nothing until confirmed", async () => {
    render(<QuickActions ctx={ctx} />);
    const box = await review();
    for (const text of ["pnpm test --run", "nuc", "/r/.worktrees/login", "login", "10m 00s"])
      expect(box.textContent).toContain(text);
    expect(box.textContent).toContain("Runs code from this checkout as the host user.");
    expect(api.startAction).not.toHaveBeenCalled();
    fireEvent.click(within(box).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.startAction).not.toHaveBeenCalled();
  });

  it("starts what was just shown, once, and asks Pi nothing", async () => {
    let started!: (v: unknown) => void;
    api.startAction.mockImplementation(() => new Promise((r) => (started = r)));
    api.actions.mockResolvedValueOnce(list("a")).mockResolvedValue(list("b"));
    render(<QuickActions ctx={ctx} />);
    await review();
    confirm();
    confirm();
    expect(api.startAction).toHaveBeenCalledTimes(1);
    expect(api.startAction).toHaveBeenCalledWith("wsp_1", {
      id: "tests",
      digest: "b".repeat(64),
      requestId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
    });
    await act(async () => started({ runId: "r1" }));
    expect((await screen.findByRole("status")).textContent).toContain("Running");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Run Tests" }).disabled).toBe(
      true,
    );
    expect(api.prompt).not.toHaveBeenCalled();
  });

  it("follows a run to its end and shows its output as text", async () => {
    api.actions.mockResolvedValue(list("a", run()));
    api.actionStatus.mockResolvedValue(
      run({ state: "failed", endedAt: Date.now(), exitCode: 2, tail: "<b>1 failed</b>" }),
    );
    render(<QuickActions ctx={ctx} />);
    await screen.findByText(/Running/);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Failed · exit 2"), {
      timeout: 4000,
    });
    expect(screen.getByLabelText("Output").textContent).toBe("<b>1 failed</b>");
    expect(screen.getByLabelText("Output").querySelector("b")).toBeNull();
    const calls = api.actionStatus.mock.calls.length;
    await new Promise((r) => setTimeout(r, 2200));
    expect(api.actionStatus).toHaveBeenCalledTimes(calls);
  }, 10_000);

  it("cancels the run that is going", async () => {
    api.actions.mockResolvedValue(list("a", run()));
    render(<QuickActions ctx={ctx} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this run" }));
    expect(api.cancelAction).toHaveBeenCalledWith("wsp_1", "r1");
    expect(screen.getByRole("status").textContent).toBe("Canceling…");
  });

  it("does not run again when the answer is lost, and shows what the host knows", async () => {
    api.startAction.mockRejectedValue(new ApiClientError("timeout", "no answer", 504));
    render(<QuickActions ctx={ctx} />);
    await review();
    api.actions.mockResolvedValue(list("c", run()));
    confirm();
    await screen.findByText(/it may have started/);
    expect((await screen.findByRole("status")).textContent).toContain("Running");
    expect(api.startAction).toHaveBeenCalledTimes(1);
  });

  it("asks to review again when the host says it changed", async () => {
    api.startAction.mockRejectedValue(
      new ApiClientError("conflict", "The action changed. Review the action", 409),
    );
    render(<QuickActions ctx={ctx} />);
    await review();
    confirm();
    await screen.findByText("The action changed. Review the action");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says where to name commands, and what is wrong with the file", async () => {
    api.actions.mockResolvedValue({ actions: [], latest: null, problem: null });
    const { unmount } = render(<QuickActions ctx={ctx} />);
    await screen.findByText("quick-actions.json");
    expect(screen.getByText("prj_1")).toBeTruthy();
    unmount();
    api.actions.mockResolvedValue({ actions: [], latest: null, problem: "not valid JSON" });
    render(<QuickActions ctx={ctx} />);
    expect((await screen.findByRole("alert")).textContent).toBe("not valid JSON");
  });

  it("offers nothing on a host that cannot run them", async () => {
    api.tools.mockResolvedValue({ search: true, edit: true, actions: false });
    render(<QuickActions ctx={ctx} />);
    await screen.findByText(/Not available on nuc/);
    expect(api.actions).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
