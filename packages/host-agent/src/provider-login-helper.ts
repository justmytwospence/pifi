import { realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * A short-lived process that runs Pi's own provider login (`ModelRuntime.login`) for the host
 * agent, which relays its prompts and sign-in links to the web app. It speaks JSON lines: stdout
 * carries what Pi shows, stdin carries answers. An answer's value is never written back out.
 *
 *   node provider-login-helper.js <piRoot> list
 *   node provider-login-helper.js <piRoot> login <providerId> <oauth|api_key>
 */

interface ProviderLike {
  id: string;
  name: string;
  auth: { oauth?: unknown; apiKey?: { login?: unknown } };
}

type AuthPromptLike = {
  signal?: AbortSignal;
  type: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder?: string;
  options?: readonly { id: string; label: string; description?: string }[];
};

type AuthEventLike =
  | { type: "info"; message: string; links?: readonly { url: string; label?: string }[] }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string }
  | { type: "progress"; message: string }
  | { type: string };

export interface RuntimeLike {
  getProviders(): readonly ProviderLike[];
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  login?(
    id: string,
    type: "oauth" | "api_key",
    interaction: {
      signal: AbortSignal;
      prompt(p: AuthPromptLike): Promise<string>;
      notify(e: AuthEventLike): void;
    },
  ): Promise<unknown>;
}

export interface HelperIo {
  args: string[];
  lines: AsyncIterable<string>;
  write(obj: unknown): void;
  loadRuntime(piRoot: string): Promise<RuntimeLike>;
}

const FAILURE_MESSAGE_MAX = 1000;

function loginCapable(p: ProviderLike): boolean {
  return !!p.auth.oauth || !!p.auth.apiKey?.login;
}

/** Run one helper command and return its exit code. */
export async function runProviderHelper(io: HelperIo): Promise<number> {
  const [piRoot, command, providerId, method] = io.args;
  if (!piRoot || (command !== "list" && command !== "login")) {
    io.write({ type: "failed", message: "Usage: <piRoot> list | login <provider> <method>" });
    return 2;
  }
  let runtime: RuntimeLike;
  try {
    runtime = await io.loadRuntime(piRoot);
  } catch (err) {
    io.write({ type: "failed", message: messageOf(err) });
    return 1;
  }
  if (command === "list") {
    const providers = runtime
      .getProviders()
      .filter(loginCapable)
      .map((p) => {
        const status = runtime.getProviderAuthStatus(p.id);
        return {
          id: p.id,
          name: p.name,
          oauth: !!p.auth.oauth,
          apiKey: !!p.auth.apiKey?.login,
          configured: status.configured,
          source: status.source ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    io.write({ type: "providers", providers });
    return 0;
  }

  const fail = (message: string) => {
    io.write({ type: "failed", message });
    return 1;
  };
  if (typeof runtime.login !== "function") {
    return fail(
      `This Pi cannot sign in from PiFi. Update Pi, or run pi auth login ${providerId} on the host.`,
    );
  }
  const provider = runtime.getProviders().find((p) => p.id === providerId);
  if (!provider) return fail(`Unknown provider ${providerId}`);
  if (method !== "oauth" && method !== "api_key") return fail("Unknown sign-in method");
  if (method === "oauth" ? !provider.auth.oauth : !provider.auth.apiKey?.login) {
    return fail(
      `${provider.name} has no ${method === "oauth" ? "account sign-in" : "API key"} login`,
    );
  }

  const abort = new AbortController();
  const waiting = new Map<string, (value: string) => void>();
  // One reader drains stdin: answers go to the prompt that asked, cancel (or EOF) aborts.
  void (async () => {
    try {
      for await (const line of io.lines) {
        let msg: { type?: string; promptId?: string; value?: unknown };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type === "cancel") abort.abort(new Error("Login cancelled"));
        else if (
          msg.type === "answer" &&
          typeof msg.promptId === "string" &&
          typeof msg.value === "string"
        ) {
          waiting.get(msg.promptId)?.(msg.value);
          waiting.delete(msg.promptId);
        }
      }
    } finally {
      abort.abort(new Error("Login cancelled"));
    }
  })();

  let n = 0;
  const interaction = {
    signal: abort.signal,
    prompt(p: AuthPromptLike): Promise<string> {
      const id = `p${++n}`;
      io.write({
        type: "prompt",
        prompt: {
          id,
          type: p.type,
          message: p.message,
          placeholder: p.placeholder ?? null,
          options:
            p.type === "select"
              ? (p.options ?? []).map((o) => ({
                  id: o.id,
                  label: o.label,
                  description: o.description ?? null,
                }))
              : null,
        },
      });
      return new Promise<string>((resolve, reject) => {
        const signal = p.signal ? AbortSignal.any([abort.signal, p.signal]) : abort.signal;
        const onAbort = () => {
          waiting.delete(id);
          io.write({ type: "prompt_closed", promptId: id });
          reject(signal.reason ?? new Error("Login cancelled"));
        };
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        waiting.set(id, (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        });
      });
    },
    notify(e: AuthEventLike): void {
      if (e.type === "auth_url") {
        const ev = e as { url: string; instructions?: string };
        io.write({
          type: "step",
          step: { kind: "auth_url", url: ev.url, instructions: ev.instructions ?? null },
        });
      } else if (e.type === "device_code") {
        const ev = e as { userCode: string; verificationUri: string };
        io.write({
          type: "step",
          step: { kind: "device_code", userCode: ev.userCode, verificationUri: ev.verificationUri },
        });
      } else if (e.type === "info") {
        const ev = e as { message: string; links?: readonly { url: string; label?: string }[] };
        io.write({
          type: "step",
          step: {
            kind: "info",
            message: ev.message,
            links: (ev.links ?? []).map((l) => ({ url: l.url, label: l.label ?? null })),
          },
        });
      } else if (e.type === "progress") {
        io.write({
          type: "step",
          step: { kind: "progress", message: (e as { message: string }).message },
        });
      }
    },
  };

  try {
    await runtime.login(provider.id, method, interaction);
    io.write({ type: "done" });
    return 0;
  } catch (err) {
    return fail(abort.signal.aborted ? "Sign-in cancelled." : messageOf(err));
  }
}

function messageOf(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, FAILURE_MESSAGE_MAX);
}

async function defaultLoadRuntime(piRoot: string): Promise<RuntimeLike> {
  const mod = (await import(pathToFileURL(join(piRoot, "dist", "index.js")).href)) as {
    ModelRuntime: {
      create(o: { allowModelNetwork: boolean; signal: AbortSignal }): Promise<RuntimeLike>;
    };
  };
  return mod.ModelRuntime.create({ allowModelNetwork: false, signal: AbortSignal.timeout(15_000) });
}

function isEntry(): boolean {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  const rl = createInterface({ input: process.stdin });
  runProviderHelper({
    args: process.argv.slice(2),
    lines: rl,
    write: (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`),
    loadRuntime: defaultLoadRuntime,
  }).then(
    (code) => process.exit(code),
    () => process.exit(1),
  );
}
