import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorUpdate, type ConnectorUpdateState } from "../src/connector-update.js";

const tick = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);

function fixture(readiness: ConnectorUpdateState["readiness"] = "ready") {
  const state: ConnectorUpdateState = { targetFingerprint: "target-a", readiness };
  const attempt = vi
    .fn<(target: string, isCurrent: () => boolean) => Promise<"deferred" | "updated">>()
    .mockResolvedValue("deferred");
  const onFailure = vi.fn();
  const onPendingChange = vi.fn();
  const update = new ConnectorUpdate({ state: () => state, attempt, onFailure, onPendingChange });
  return { state, attempt, onFailure, onPendingChange, update };
}

describe("connector updates", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(["current", "ineligible", "detached"] as const)("does no %s work", (readiness) => {
    const f = fixture(readiness);
    f.update.reconcile();
    expect(f.update.pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.attempt).not.toHaveBeenCalled();
  });

  it("waits two seconds and coalesces evidence while waiting and in flight", async () => {
    const f = fixture();
    const attempt = Promise.withResolvers<"updated">();
    f.attempt.mockReturnValueOnce(attempt.promise);
    f.update.reconcile();
    await tick(1_999);
    f.update.reconcile();
    expect(f.attempt).not.toHaveBeenCalled();
    expect(f.update.pending).toBe(true);
    await tick(1);
    expect(f.attempt).toHaveBeenCalledExactlyOnceWith("target-a", expect.any(Function));
    f.update.reconcile();
    await tick(60_000);
    expect(f.attempt).toHaveBeenCalledOnce();
    f.state.readiness = "current";
    attempt.resolve("updated");
    await tick(0);
    expect(f.update.pending).toBe(false);
    expect(f.onPendingChange).toHaveBeenCalledTimes(2);
  });

  it("waits indefinitely on known holds and retries only an explicit deferral", async () => {
    const f = fixture("held");
    f.update.reconcile();
    await tick(120_000);
    expect(f.update.pending).toBe(true);
    expect(f.onFailure).not.toHaveBeenCalled();
    expect(f.attempt).not.toHaveBeenCalled();
    f.state.readiness = "ready";
    f.update.reconcile();
    await tick();
    expect(f.attempt).toHaveBeenCalledOnce();
    await tick();
    expect(f.attempt).toHaveBeenCalledTimes(2);
  });

  it("lets a manual winner clear the job before sending", async () => {
    const f = fixture();
    f.update.reconcile();
    await tick(1_000);
    f.state.readiness = "current";
    f.update.reconcile();
    await tick(60_000);
    expect(f.update.pending).toBe(false);
    expect(f.attempt).not.toHaveBeenCalled();
  });

  it("allows an idle attachment thirty seconds for its binding, then exposes failure once", async () => {
    const f = fixture("held");
    f.update.reconcile();
    await tick(60_000);
    f.state.readiness = "unbound";
    f.update.reconcile();
    await tick(29_999);
    expect(f.update.pending).toBe(true);
    expect(f.onFailure).not.toHaveBeenCalled();
    await tick(1);
    expect(f.update.pending).toBe(false);
    expect(f.onFailure).toHaveBeenCalledOnce();
    expect(f.attempt).not.toHaveBeenCalled();
    f.state.readiness = "ready";
    f.update.reconcile();
    await tick(60_000);
    expect(f.attempt).not.toHaveBeenCalled();
    expect(f.onFailure).toHaveBeenCalledOnce();
  });

  it("settles a binding without rescheduling the first timer", async () => {
    const f = fixture("unbound");
    f.update.reconcile();
    await tick(1_999);
    f.state.readiness = "ready";
    f.update.reconcile();
    await tick(1);
    expect(f.attempt).toHaveBeenCalledOnce();
  });

  it("latches a failed target through a same-target reload/reconnect and clears on a new target", async () => {
    const f = fixture();
    const attempt = Promise.withResolvers<"updated">();
    f.attempt.mockReturnValueOnce(attempt.promise).mockRejectedValue(new Error("ambiguous"));
    f.update.reconcile();
    await tick();
    f.state.readiness = "ineligible";
    f.update.reconcile();
    expect(f.update.pending).toBe(true);
    f.state.readiness = "ready";
    f.update.reconcile();
    attempt.reject(new Error("replacement was still stale"));
    await tick(0);
    f.update.reconcile();
    await tick(60_000);
    expect(f.update.pending).toBe(false);
    expect(f.attempt).toHaveBeenCalledOnce();
    expect(f.onFailure).toHaveBeenCalledOnce();
    f.state.targetFingerprint = "target-b";
    f.update.reconcile();
    await tick();
    expect(f.attempt).toHaveBeenLastCalledWith("target-b", expect.any(Function));
    expect(f.onFailure).toHaveBeenCalledTimes(2);
  });

  it.each(["current", "detached"] as const)("retires the failure latch when %s", async (reset) => {
    const f = fixture();
    f.attempt.mockRejectedValueOnce(new Error("failed"));
    f.update.reconcile();
    await tick();
    expect(f.update.pending).toBe(false);
    f.state.readiness = reset;
    f.update.reconcile();
    f.state.readiness = "ready";
    f.update.reconcile();
    await tick();
    expect(f.attempt).toHaveBeenCalledTimes(2);
  });

  it("does not overlap new targets with an obsolete attempt or log its failure", async () => {
    const f = fixture();
    const attempt = Promise.withResolvers<"updated">();
    f.attempt.mockReturnValueOnce(attempt.promise);
    f.update.reconcile();
    await tick();
    const fence = f.attempt.mock.calls[0][1];
    f.state.targetFingerprint = "target-b";
    f.update.reconcile();
    expect(fence()).toBe(false);
    await tick(60_000);
    expect(f.attempt).toHaveBeenCalledOnce();
    attempt.reject(new Error("obsolete"));
    await tick();
    expect(f.onFailure).not.toHaveBeenCalled();
    expect(f.attempt).toHaveBeenCalledTimes(2);
    expect(f.attempt).toHaveBeenLastCalledWith("target-b", expect.any(Function));
  });

  it("disposes a waiting attachment and ignores an in-flight result at shutdown", async () => {
    const waiting = fixture();
    waiting.update.reconcile();
    waiting.update.dispose();
    expect(waiting.update.pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const replacement = fixture();
    const attempt = Promise.withResolvers<"updated">();
    replacement.attempt.mockReturnValueOnce(attempt.promise);
    replacement.update.reconcile();
    await tick();
    expect(waiting.attempt).not.toHaveBeenCalled();
    expect(replacement.attempt).toHaveBeenCalledOnce();
    replacement.update.dispose();
    attempt.reject(new Error("shutdown"));
    await tick(60_000);
    expect(replacement.onFailure).not.toHaveBeenCalled();
    expect(replacement.update.pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
