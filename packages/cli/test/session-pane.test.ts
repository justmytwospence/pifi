import { ApiRequestError } from "@pifi/terminal";
import { describe, expect, it, vi } from "vitest";
import { SESSION_TOKEN, SOURCE, VIEW_TOKEN } from "../src/herdr/mirror.js";
import { herdrPane } from "../src/herdr/pane.js";
import { recoverSession } from "../src/mirror/recover-session.js";
import { runSessionPane } from "../src/mirror/session-pane.js";

const connection = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  conn: { url: "http://coordinator", credential: null },
}));
vi.mock("../src/context.js", () => ({ connect: () => connection }));

describe("session pane", () => {
  it("releases its claim even when attachment throws", async () => {
    connection.api.get.mockResolvedValue({ runtime: "idle", terminal: true, archivedAt: null });
    const hooks = {
      noun: "tab" as const,
      claim: vi.fn(),
      release: vi.fn(),
      closeContainer: vi.fn(),
    };
    await expect(
      runSessionPane({ err: vi.fn() } as any, "s", {}, hooks, {
        runRaw: vi.fn().mockRejectedValue(new Error("failed")),
        readKey: (signal) =>
          new Promise((_resolve, reject) =>
            signal?.addEventListener("abort", () => reject(signal.reason)),
          ),
      }),
    ).rejects.toThrow("failed");
    expect(hooks.release).toHaveBeenCalledOnce();
    expect(hooks.closeContainer).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps the herdr claim at the detached menu during read recovery (after attachment: %s)",
    async (afterAttachment) => {
      vi.useFakeTimers();
      try {
        const live = { title: "Test", runtime: "idle", terminal: true, archivedAt: null };
        const get = connection.api.get.mockReset();
        if (afterAttachment) get.mockResolvedValueOnce(live);
        get.mockRejectedValueOnce(new ApiRequestError(503, "internal", "offline"));
        get.mockResolvedValue(live);
        connection.api.post.mockClear();
        const runRaw = vi.fn();
        if (afterAttachment) runRaw.mockResolvedValueOnce({ reason: "closed", message: "closed" });
        runRaw.mockResolvedValue({ reason: "detached" });
        const call = vi.fn().mockResolvedValue({ pane: { tab_id: "w1:t1" } });
        const err = vi.fn();
        let recoveryKey: (key: string) => void;
        let menuKey: (key: string) => void;
        const pane = herdrPane(
          { err, env: { HERDR_PANE_ID: "w1:p1" } } as any,
          "s",
          {},
          {
            call,
            runRaw,
            readKey: (signal) =>
              new Promise<string>((resolve, reject) => {
                if (signal) {
                  recoveryKey = resolve;
                  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
                } else {
                  menuKey = resolve;
                }
              }),
          },
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(err).toHaveBeenCalledWith(expect.stringContaining("Reconnecting"));
        recoveryKey!("\u001d");
        await vi.advanceTimersByTimeAsync(10_000);
        expect(err).toHaveBeenLastCalledWith(expect.stringContaining("Enter: reattach"));
        expect(get).toHaveBeenCalledTimes(afterAttachment ? 2 : 1);
        expect(get.mock.lastCall?.[1].signal.aborted).toBe(true);
        expect(runRaw).toHaveBeenCalledTimes(afterAttachment ? 1 : 0);
        // Keep both ownership records in place: no unclaimed shell for the mirror to restart.
        expect(call.mock.calls).toEqual([
          ["pane.report_agent", expect.objectContaining({ agent: SOURCE, agent_session_id: "s" })],
          ["pane.report_metadata", expect.objectContaining({ tokens: { [SESSION_TOKEN]: "s" } })],
        ]);
        expect(connection.api.post).not.toHaveBeenCalled();

        menuKey!("\r");
        await vi.advanceTimersByTimeAsync(0);
        expect(runRaw).toHaveBeenCalledTimes(afterAttachment ? 2 : 1);
        expect(connection.api.post).not.toHaveBeenCalled();
        // Explicitly closing is separate from detaching.
        menuKey!("q");
        await pane;
        expect(call).toHaveBeenCalledWith("pane.release_agent", expect.anything());
        expect(call).toHaveBeenCalledWith("tab.close", { tab_id: "w1:t1" });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("offers resume rather than automatically resuming a stopped session after closure", async () => {
    connection.api.post.mockClear();
    connection.api.get
      .mockReset()
      .mockResolvedValueOnce({ title: "Test", runtime: "idle", terminal: true, archivedAt: null })
      .mockResolvedValue({ title: "Test", runtime: "stopped", terminal: true, archivedAt: null });
    const hooks = {
      noun: "tab" as const,
      claim: vi.fn(),
      release: vi.fn(),
      closeContainer: vi.fn(),
    };
    const err = vi.fn();
    await runSessionPane({ err } as any, "s", {}, hooks, {
      runRaw: vi.fn().mockResolvedValue({ reason: "closed", message: "stopped" }),
      readKey: vi.fn().mockResolvedValue("q"),
    });
    expect(err).toHaveBeenCalledWith(expect.stringContaining("Enter: resume"));
    expect(connection.api.post).not.toHaveBeenCalled();
    expect(hooks.release).toHaveBeenCalledOnce();
    expect(hooks.closeContainer).toHaveBeenCalledOnce();
  });
});

describe("one-time view lifecycle (--view-only-lifecycle)", () => {
  it("never resumes a stopped session and only closes the view", async () => {
    connection.api.post.mockClear();
    connection.api.get
      .mockReset()
      .mockResolvedValueOnce({ title: "Test", runtime: "idle", terminal: true, archivedAt: null })
      .mockResolvedValue({ title: "Test", runtime: "stopped", terminal: true, archivedAt: null });
    const hooks = {
      noun: "tab" as const,
      viewOnly: true,
      claim: vi.fn(),
      release: vi.fn(),
      closeContainer: vi.fn(),
    };
    const err = vi.fn();
    const keys = ["\r", "q"];
    await runSessionPane({ err } as any, "s", {}, hooks, {
      runRaw: vi.fn().mockResolvedValue({ reason: "closed", message: "stopped" }),
      // Keys go to the menus, not to read recovery (which listens with a signal).
      readKey: (signal) =>
        signal ? new Promise<string>(() => {}) : Promise.resolve(keys.shift() ?? "q"),
    });
    const lines = err.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([
      "Test is stopped. Enter: check again   q: close view",
      "Test is stopped. Enter: check again   q: close view",
    ]);
    expect(lines.join("\n")).not.toMatch(/resume|archives/);
    expect(connection.api.post).not.toHaveBeenCalled();
    expect(hooks.release).toHaveBeenCalledOnce();
    expect(hooks.closeContainer).toHaveBeenCalledOnce();
  });

  it("says q closes the view when detached, and marks the herdr pane as a view", async () => {
    connection.api.post.mockClear();
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "Test", runtime: "idle", terminal: true, archivedAt: null });
    const call = vi.fn().mockResolvedValue({ pane: { tab_id: "w1:t1" } });
    const err = vi.fn();
    await herdrPane(
      { err, env: { HERDR_PANE_ID: "w1:p1", PIFI_HERDR_LAUNCHER: "/l" } } as any,
      "s",
      { viewOnlyLifecycle: true },
      {
        call,
        runRaw: vi.fn().mockResolvedValue({ reason: "detached" }),
        readKey: vi.fn().mockResolvedValue("q"),
      },
    );
    expect(err).toHaveBeenCalledWith("Detached from Test. Enter: reattach   q: close view");
    expect(call).toHaveBeenCalledWith(
      "pane.report_agent",
      expect.objectContaining({ resume_argv: ["sh", "/l", "pane", "s", "--view-only-lifecycle"] }),
    );
    expect(call).toHaveBeenCalledWith(
      "pane.report_metadata",
      expect.objectContaining({ tokens: { [SESSION_TOKEN]: "s", [VIEW_TOKEN]: "s" } }),
    );
    // Closing the view clears both marks and closes only its tab.
    expect(call).toHaveBeenCalledWith(
      "pane.report_metadata",
      expect.objectContaining({ tokens: { [SESSION_TOKEN]: null, [VIEW_TOKEN]: null } }),
    );
    expect(call).toHaveBeenCalledWith("tab.close", { tab_id: "w1:t1" });
    expect(connection.api.post).not.toHaveBeenCalled();
  });

  it("keeps the mirror's lifecycle without the option", async () => {
    connection.api.get
      .mockReset()
      .mockResolvedValue({ title: "Test", runtime: "idle", terminal: true, archivedAt: null });
    const call = vi.fn().mockResolvedValue({ pane: { tab_id: "w1:t1" } });
    const err = vi.fn();
    await herdrPane(
      { err, env: { HERDR_PANE_ID: "w1:p1", PIFI_HERDR_LAUNCHER: "/l" } } as any,
      "s",
      {},
      {
        call,
        runRaw: vi.fn().mockResolvedValue({ reason: "detached" }),
        readKey: vi.fn().mockResolvedValue("q"),
      },
    );
    expect(err).toHaveBeenCalledWith(
      "Detached from Test. Enter: reattach   q: close tab (archives it)",
    );
    expect(call).toHaveBeenCalledWith(
      "pane.report_agent",
      expect.objectContaining({ resume_argv: ["sh", "/l", "pane", "s"] }),
    );
  });
});

describe("session read recovery", () => {
  it("retries a temporary failure and cancels the key reader before returning", async () => {
    vi.useFakeTimers();
    try {
      const fetchSession = vi
        .fn()
        .mockRejectedValueOnce(new ApiRequestError(503, "internal", "offline"))
        .mockResolvedValue({ runtime: "idle" });
      let aborted = false;
      const readKey = (signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            reject(signal.reason);
          });
        });
      const report = vi.fn();
      const result = recoverSession(fetchSession, readKey, report);
      await vi.advanceTimersByTimeAsync(500);
      expect(await result).toEqual({ runtime: "idle" });
      expect(aborted).toBe(true);
      expect(report).toHaveBeenCalledOnce();
      expect(fetchSession).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops on Ctrl+] and does not retry authorization failures", async () => {
    const fetchSession = vi
      .fn()
      .mockRejectedValue(new ApiRequestError(0, "host_unreachable", "offline"));
    expect(
      await recoverSession(
        fetchSession,
        async () => "\u001d",
        () => {},
      ),
    ).toBeNull();
    expect(fetchSession).toHaveBeenCalledOnce();
    const forbidden = new ApiRequestError(403, "forbidden", "forbidden");
    await expect(
      recoverSession(
        async () => {
          throw forbidden;
        },
        async () => "",
        () => {},
      ),
    ).rejects.toBe(forbidden);
  });
});
