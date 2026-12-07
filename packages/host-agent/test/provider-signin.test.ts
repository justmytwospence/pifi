import { afterEach, describe, expect, it, vi } from "vitest";
import { type HelperProc, ProviderSignIns } from "../src/provider-signin.js";

/** A helper we script line by line. */
class FakeHelper implements HelperProc {
  sent: any[] = [];
  killed = false;
  private queue: string[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  private exit!: (code: number | null) => void;
  exited = new Promise<number | null>((r) => (this.exit = r));
  emit(obj: unknown) {
    this.queue.push(JSON.stringify(obj));
    this.wake?.();
  }
  end(code = 0) {
    this.ended = true;
    this.wake?.();
    this.exit(code);
  }
  send(obj: unknown) {
    this.sent.push(obj);
  }
  kill() {
    this.killed = true;
    this.end(null);
  }
  lines = {
    [Symbol.asyncIterator]: async function* (this: FakeHelper) {
      while (true) {
        if (this.queue.length) yield this.queue.shift()!;
        else if (this.ended) return;
        else await new Promise<void>((r) => (this.wake = r));
      }
    }.bind(this),
  } as AsyncIterable<string>;
}

function setup() {
  const helpers: { args: string[]; proc: FakeHelper }[] = [];
  const flows = new ProviderSignIns({
    log: { warn: () => {} },
    spawnHelper: (args) => {
      const proc = new FakeHelper();
      helpers.push({ args, proc });
      if (args[0] === "list") {
        proc.emit({
          type: "providers",
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              oauth: true,
              apiKey: true,
              configured: false,
              source: null,
            },
          ],
        });
      }
      return proc;
    },
  });
  const login = () => helpers.filter((h) => h.args[0] === "login");
  return { flows, helpers, login };
}

const PROMPT = {
  id: "p1",
  type: "manual_code",
  message: "Paste",
  placeholder: null,
  options: null,
};

afterEach(() => vi.useRealTimers());

describe("ProviderSignIns", () => {
  it("starts waiting with the sign-in link and the question", async () => {
    const { flows, login } = setup();
    const started = flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(login()).toHaveLength(1));
    const proc = login()[0]!.proc;
    proc.emit({ type: "step", step: { kind: "auth_url", url: "https://x/y", instructions: null } });
    proc.emit({ type: "prompt", prompt: PROMPT });
    const view = await started;
    expect(view).toMatchObject({ state: "waiting", providerName: "Anthropic", method: "oauth" });
    expect(view.steps[0]).toMatchObject({ kind: "auth_url" });
    await vi.waitFor(() => expect(flows.status(view.flowId).prompt).toMatchObject({ id: "p1" }));
  });

  it("sends an answer once, refuses a stale one and finishes signed in", async () => {
    const { flows, login } = setup();
    const started = flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(login()).toHaveLength(1));
    const proc = login()[0]!.proc;
    proc.emit({ type: "prompt", prompt: PROMPT });
    const { flowId } = await started;
    await vi.waitFor(() => expect(flows.status(flowId).prompt?.id).toBe("p1"));
    const answered = flows.answer(flowId, "p1", "code#state");
    expect(proc.sent).toEqual([{ type: "answer", promptId: "p1", value: "code#state" }]);
    proc.emit({ type: "done" });
    expect((await answered).state).toBe("signed_in");
    await expect(flows.answer(flowId, "p1", "again")).rejects.toMatchObject({ code: "conflict" });
    expect(JSON.stringify(flows.status(flowId))).not.toContain("code#state");
  });

  it("fails when the helper exits early or reports a failure", async () => {
    const early = setup();
    const a = early.flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(early.login()).toHaveLength(1));
    early.login()[0]!.proc.end(1);
    expect(await a).toMatchObject({ state: "failed", message: "Sign-in stopped unexpectedly." });

    const failed = setup();
    const b = failed.flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(failed.login()).toHaveLength(1));
    failed.login()[0]!.proc.emit({ type: "failed", message: "Nope" });
    expect(await b).toMatchObject({ state: "failed", message: "Nope" });
    expect(failed.login()[0]!.proc.killed).toBe(true);
  });

  it("cancels, tells the helper, and replaces an unfinished flow for the same provider", async () => {
    const { flows, login } = setup();
    const first = flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(login()).toHaveLength(1));
    login()[0]!.proc.emit({ type: "prompt", prompt: PROMPT });
    const view = await first;
    const second = flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(login()).toHaveLength(2));
    expect(login()[0]!.proc.sent).toContainEqual({ type: "cancel" });
    expect(() => flows.status(view.flowId)).toThrowError(/has ended/);
    login()[1]!.proc.emit({ type: "prompt", prompt: PROMPT });
    const live = await second;
    expect(flows.cancel(live.flowId).state).toBe("cancelled");
    expect(login()[1]!.proc.sent).toContainEqual({ type: "cancel" });
  });

  it("lists providers and forgets finished flows after a while", async () => {
    const { flows, login } = setup();
    expect((await flows.providers()).providers[0]).toMatchObject({ id: "anthropic" });
    const started = flows.start({ providerId: "anthropic", method: "oauth" });
    await vi.waitFor(() => expect(login()).toHaveLength(1));
    login()[0]!.proc.emit({ type: "done" });
    const { flowId } = await started;
    expect(flows.status(flowId).state).toBe("signed_in");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect(() => flows.status(flowId)).toThrowError(/has ended/);
  });
});
