import { ApiClient, ApiRequestError } from "@pifi/terminal";
import { describe, expect, it, vi } from "vitest";
import { recoverSession } from "../src/mirror/recover-session.js";

function keys() {
  let send!: (key: string) => void;
  let active = 0;
  const read = (signal?: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      active++;
      const abort = () => {
        active--;
        reject(signal?.reason);
      };
      send = (key) => {
        signal?.removeEventListener("abort", abort);
        active--;
        resolve(key);
      };
      signal?.addEventListener("abort", abort, { once: true });
    });
  return { read, send: (key: string) => send(key), active: () => active };
}

describe("recoverSession", () => {
  it.each([
    new TypeError("fetch failed"),
    Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
    ...[0, 408, 429, 500, 503].map((status) => new ApiRequestError(status, "error", "offline")),
  ])("retries a transient failure: %s", async (error) => {
    vi.useFakeTimers();
    try {
      const input = keys();
      const fetchSession = vi.fn().mockRejectedValueOnce(error).mockResolvedValue("session");
      const report = vi.fn();
      const onRetry = vi.fn();
      const result = recoverSession(fetchSession, input.read, report, onRetry);
      await vi.advanceTimersByTimeAsync(500);
      await expect(result).resolves.toBe("session");
      expect(fetchSession).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenCalledOnce();
      expect(onRetry).toHaveBeenCalledOnce();
      expect(input.active()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts an in-flight fetch and removes input on Ctrl+] even if fetch rejects later", async () => {
    const input = keys();
    let rejectFetch!: (error: Error) => void;
    let signal!: AbortSignal;
    const result = recoverSession(
      (s) => {
        signal = s;
        return new Promise((_resolve, reject) => {
          rejectFetch = reject;
        });
      },
      input.read,
      vi.fn(),
    );
    input.send("\u001d");
    await expect(result).resolves.toBeNull();
    expect(signal.aborted).toBe(true);
    expect(input.active()).toBe(0);
    rejectFetch(new Error("late failure"));
    await Promise.resolve();
  });

  it("passes cancellation through the API client to fetch", async () => {
    const input = keys();
    let fetchSignal: AbortSignal | null | undefined;
    const api = new ApiClient({
      coordinatorUrl: "http://coordinator",
      credential: null,
      fetch: async (_url, init) => {
        fetchSignal = init?.signal;
        return new Promise((_resolve, reject) =>
          fetchSignal?.addEventListener("abort", () => reject(fetchSignal?.reason), { once: true }),
        );
      },
    });
    const result = recoverSession((signal) => api.get("/session", { signal }), input.read, vi.fn());
    input.send("\u001d");
    await expect(result).resolves.toBeNull();
    expect(fetchSignal?.aborted).toBe(true);
    expect(input.active()).toBe(0);
  });

  it("cancels backoff on Ctrl+]", async () => {
    vi.useFakeTimers();
    try {
      const input = keys();
      const fetchSession = vi.fn().mockRejectedValue(new TypeError("network"));
      const result = recoverSession(fetchSession, input.read, vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      input.send("\u001d");
      await expect(result).resolves.toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      expect(input.active()).toBe(0);
      expect(fetchSession).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([new ApiRequestError(403, "forbidden", "forbidden"), new Error("bug")])(
    "propagates non-transient errors and cleans up input: %s",
    async (error) => {
      const input = keys();
      await expect(
        recoverSession(
          async () => {
            throw error;
          },
          input.read,
          vi.fn(),
        ),
      ).rejects.toBe(error);
      expect(input.active()).toBe(0);
    },
  );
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
