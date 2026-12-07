import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolvePiPackageRoot } from "@pifi/pi-runtime";
import {
  PiFiError,
  ProviderList,
  type ProviderSignIn,
  ProviderSignInPrompt,
  ProviderSignInStep,
} from "@pifi/protocol";

/** One running helper process: JSON lines out, JSON lines in. */
export interface HelperProc {
  lines: AsyncIterable<string>;
  send(obj: unknown): void;
  kill(): void;
  exited: Promise<number | null>;
}

export interface ProviderSignInsOptions {
  piBin?: string;
  env?: Record<string, string | undefined>;
  log: { warn(o: object, m: string): void };
  /** Tests inject a scripted helper. `args` start with the Pi package root. */
  spawnHelper?: (args: string[]) => HelperProc;
}

const START_WAIT_MS = 20_000;
const ANSWER_WAIT_MS = 40_000;
const LIST_WAIT_MS = 20_000;
const FLOW_TTL_MS = 10 * 60_000;
const KEEP_DONE_MS = 5 * 60_000;
const KILL_AFTER_MS = 3_000;
const MAX_STEPS = 20;

const FINAL = new Set<ProviderSignIn["state"]>(["signed_in", "failed", "cancelled"]);

interface Flow {
  view: ProviderSignIn;
  proc: HelperProc;
  waiters: Set<() => void>;
  expires: NodeJS.Timeout | null;
  doneAt: number | null;
}

function defaultSpawn(env: Record<string, string | undefined> | undefined) {
  return (args: string[]): HelperProc => {
    const script = fileURLToPath(new URL("./provider-login-helper.js", import.meta.url));
    const child: ChildProcess = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env } as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Nothing the helper prints on stderr is relayed: it could echo what was typed.
    child.stderr?.resume();
    // Writing to a helper that just exited must not crash the host agent (EPIPE).
    child.stdin?.on("error", () => {});
    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
      child.once("error", () => resolve(null));
    });
    return {
      lines: createInterface({ input: child.stdout! }),
      send: (obj) => {
        if (child.exitCode !== null || !child.stdin?.writable) return;
        child.stdin.write(`${JSON.stringify(obj)}\n`);
      },
      kill: () => {
        child.kill("SIGTERM");
      },
      exited,
    };
  };
}

/**
 * Pi's own provider login (`ModelRuntime.login`), run in a helper process so it works for every
 * session on the host. Pi saves the credential in its `auth.json`; sessions read it from there.
 */
export class ProviderSignIns {
  private readonly flows = new Map<string, Flow>();

  constructor(private readonly opts: ProviderSignInsOptions) {}

  private spawnHelper(args: string[]): HelperProc {
    if (this.opts.spawnHelper) return this.opts.spawnHelper(args);
    const root = resolvePiPackageRoot(this.opts.piBin);
    if (!root) {
      throw new PiFiError("unsupported_capability", "Pi is not installed where PiFi can find it");
    }
    return defaultSpawn(this.opts.env)([root, ...args]);
  }

  async providers(): Promise<ProviderList> {
    const proc = this.spawnHelper(["list"]);
    try {
      const found = await Promise.race([
        (async () => {
          for await (const line of proc.lines) {
            try {
              const msg = JSON.parse(line) as { type?: string };
              if (msg.type === "providers") return msg;
            } catch {
              // not ours
            }
          }
          return null;
        })(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), LIST_WAIT_MS).unref?.()),
      ]);
      const parsed = found ? ProviderList.safeParse(found) : null;
      if (!parsed?.success) throw new PiFiError("internal", "Could not read Pi's providers");
      return parsed.data;
    } finally {
      proc.kill();
    }
  }

  async start(p: { providerId: string; method: "oauth" | "api_key" }): Promise<ProviderSignIn> {
    this.prune();
    for (const [id, f] of this.flows) {
      if (f.view.providerId === p.providerId && !FINAL.has(f.view.state)) {
        this.finish(f, "cancelled", null);
        this.flows.delete(id);
      }
    }
    let providerName = p.providerId;
    try {
      providerName =
        (await this.providers()).providers.find((x) => x.id === p.providerId)?.name ?? providerName;
    } catch {
      // The name is only a label.
    }
    const proc = this.spawnHelper(["login", p.providerId, p.method]);
    const flowId = randomUUID().replace(/-/g, "");
    const flow: Flow = {
      view: {
        flowId,
        providerId: p.providerId,
        providerName,
        method: p.method,
        state: "starting",
        steps: [],
        prompt: null,
        message: null,
      },
      proc,
      waiters: new Set(),
      expires: null,
      doneAt: null,
    };
    this.flows.set(flowId, flow);
    flow.expires = setTimeout(() => this.finish(flow, "cancelled", null), FLOW_TTL_MS);
    flow.expires.unref?.();
    void this.read(flow);
    await this.waitFor(flow, (v) => v.state !== "starting", START_WAIT_MS);
    return flow.view;
  }

  status(flowId: string): ProviderSignIn {
    return this.lookup(flowId).view;
  }

  async answer(flowId: string, promptId: string, value: string): Promise<ProviderSignIn> {
    const flow = this.lookup(flowId);
    if (flow.view.prompt?.id !== promptId || FINAL.has(flow.view.state)) {
      throw new PiFiError("conflict", "That question was already answered");
    }
    this.update(flow, { prompt: null, state: "waiting" });
    flow.proc.send({ type: "answer", promptId, value });
    const before = flow.view;
    await this.waitFor(flow, (v) => v !== before, ANSWER_WAIT_MS);
    return flow.view;
  }

  cancel(flowId: string): ProviderSignIn {
    const flow = this.lookup(flowId);
    this.finish(flow, "cancelled", null);
    return flow.view;
  }

  shutdown(): void {
    for (const f of this.flows.values()) this.finish(f, "cancelled", null);
  }

  private lookup(flowId: string): Flow {
    this.prune();
    const flow = this.flows.get(flowId);
    if (!flow) throw new PiFiError("not_found", "This sign-in has ended. Start it again.");
    return flow;
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, f] of this.flows)
      if (f.doneAt !== null && now - f.doneAt > KEEP_DONE_MS) this.flows.delete(id);
  }

  private update(flow: Flow, patch: Partial<ProviderSignIn>): void {
    flow.view = { ...flow.view, ...patch };
    for (const w of [...flow.waiters]) w();
  }

  private waitFor(flow: Flow, done: (v: ProviderSignIn) => boolean, ms: number): Promise<void> {
    if (done(flow.view)) return Promise.resolve();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        flow.waiters.delete(check);
        resolve();
      };
      const check = () => {
        if (done(flow.view)) end();
      };
      const timer = setTimeout(end, ms);
      timer.unref?.();
      flow.waiters.add(check);
    });
  }

  private async read(flow: Flow): Promise<void> {
    try {
      for await (const line of flow.proc.lines) {
        let msg: {
          type?: string;
          step?: ProviderSignInStep;
          prompt?: ProviderSignInPrompt;
          promptId?: string;
          message?: string;
        };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (FINAL.has(flow.view.state)) continue;
        if (msg.type === "step" && msg.step) {
          // Only what the wire allows reaches the coordinator; anything else is dropped here.
          const step = ProviderSignInStep.safeParse(msg.step);
          if (!step.success) continue;
          this.update(flow, {
            state: "waiting",
            steps: [...flow.view.steps, step.data].slice(-MAX_STEPS),
          });
        } else if (msg.type === "prompt" && msg.prompt) {
          const prompt = ProviderSignInPrompt.safeParse(msg.prompt);
          if (!prompt.success) {
            this.finish(
              flow,
              "failed",
              "Pi asked something PiFi cannot show. Sign in on the host.",
            );
            continue;
          }
          this.update(flow, { state: "waiting", prompt: prompt.data });
        } else if (msg.type === "prompt_closed") {
          if (flow.view.prompt?.id === msg.promptId) this.update(flow, { prompt: null });
        } else if (msg.type === "done") {
          this.finish(flow, "signed_in", null);
        } else if (msg.type === "failed") {
          this.finish(flow, "failed", String(msg.message ?? "Sign-in failed.").slice(0, 1000));
        }
      }
    } catch (err) {
      this.opts.log.warn({ err: String(err) }, "provider sign-in helper stream failed");
    }
    await flow.proc.exited.catch(() => null);
    if (!FINAL.has(flow.view.state)) this.finish(flow, "failed", "Sign-in stopped unexpectedly.");
  }

  private finish(
    flow: Flow,
    state: "signed_in" | "failed" | "cancelled",
    message: string | null,
  ): void {
    if (FINAL.has(flow.view.state)) return;
    flow.doneAt = Date.now();
    if (flow.expires) clearTimeout(flow.expires);
    flow.expires = null;
    this.update(flow, { state, prompt: null, message });
    if (state === "cancelled") {
      flow.proc.send({ type: "cancel" });
      const t = setTimeout(() => flow.proc.kill(), KILL_AFTER_MS);
      t.unref?.();
      void flow.proc.exited.then(
        () => clearTimeout(t),
        () => clearTimeout(t),
      );
    } else if (state === "failed") flow.proc.kill();
  }
}
