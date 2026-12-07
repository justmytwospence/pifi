import { describe, expect, it } from "vitest";
import {
  type HelperIo,
  type RuntimeLike,
  runProviderHelper,
} from "../src/provider-login-helper.js";

/** A stdin we can push JSON lines into, one at a time. */
function input() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(obj: unknown) {
      queue.push(JSON.stringify(obj));
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    lines: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (queue.length) yield queue.shift()!;
          else if (closed) return;
          else await new Promise<void>((r) => (wake = r));
        }
      },
    } as AsyncIterable<string>,
  };
}

const providers = [
  { id: "zed", name: "Zed", auth: { apiKey: { login: () => {} } } },
  { id: "anthropic", name: "Anthropic", auth: { oauth: {}, apiKey: { login: () => {} } } },
  { id: "ambient", name: "Ambient", auth: { apiKey: {} } },
];

function setup(args: string[], runtime: Partial<RuntimeLike> = {}) {
  const stdin = input();
  const out: any[] = [];
  const io: HelperIo = {
    args,
    lines: stdin.lines,
    write: (o) => out.push(o),
    loadRuntime: async () => ({
      getProviders: () => providers,
      getProviderAuthStatus: (id) =>
        id === "anthropic" ? { configured: true, source: "stored" } : { configured: false },
      ...runtime,
    }),
  };
  return { stdin, out, run: () => runProviderHelper(io) };
}

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(fn()).toBe(true);
};

describe("provider login helper", () => {
  it("lists login-capable providers by name", async () => {
    const h = setup(["/pi", "list"]);
    expect(await h.run()).toBe(0);
    expect(h.out).toEqual([
      {
        type: "providers",
        providers: [
          {
            id: "anthropic",
            name: "Anthropic",
            oauth: true,
            apiKey: true,
            configured: true,
            source: "stored",
          },
          { id: "zed", name: "Zed", oauth: false, apiKey: true, configured: false, source: null },
        ],
      },
    ]);
  });

  it("relays the sign-in link and a pasted code without echoing it", async () => {
    let received = "";
    const h = setup(["/pi", "login", "anthropic", "oauth"], {
      login: async (_id, _type, interaction) => {
        interaction.notify({
          type: "auth_url",
          url: "https://claude.ai/oauth",
          instructions: "Sign in",
        });
        received = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
      },
    });
    const done = h.run();
    await until(() => h.out.some((o) => o.type === "prompt"));
    h.stdin.push({ type: "answer", promptId: "p1", value: "code#state" });
    expect(await done).toBe(0);
    expect(received).toBe("code#state");
    expect(h.out.map((o) => o.type)).toEqual(["step", "prompt", "done"]);
    expect(h.out[0].step).toEqual({
      kind: "auth_url",
      url: "https://claude.ai/oauth",
      instructions: "Sign in",
    });
    expect(JSON.stringify(h.out)).not.toContain("code#state");
  });

  it("closes a prompt whose signal aborts", async () => {
    const ac = new AbortController();
    const h = setup(["/pi", "login", "anthropic", "oauth"], {
      login: async (_id, _type, interaction) => {
        const pending = interaction.prompt({ type: "text", message: "Code", signal: ac.signal });
        await pending.catch(() => {});
      },
    });
    const done = h.run();
    await until(() => h.out.some((o) => o.type === "prompt"));
    ac.abort(new Error("callback won"));
    expect(await done).toBe(0);
    expect(h.out).toContainEqual({ type: "prompt_closed", promptId: "p1" });
  });

  it("fails with a cancel message when asked to cancel", async () => {
    const h = setup(["/pi", "login", "anthropic", "oauth"], {
      login: async (_id, _type, interaction) => {
        await interaction.prompt({ type: "text", message: "Code" });
      },
    });
    const done = h.run();
    await until(() => h.out.some((o) => o.type === "prompt"));
    h.stdin.push({ type: "cancel" });
    expect(await done).toBe(1);
    expect(h.out.at(-1)).toEqual({ type: "failed", message: "Sign-in cancelled." });
  });

  it("explains when Pi cannot log in, the provider is unknown or the method is missing", async () => {
    const noLogin = setup(["/pi", "login", "anthropic", "oauth"]);
    expect(await noLogin.run()).toBe(1);
    expect(noLogin.out[0].message).toMatch(/cannot sign in from PiFi/);

    const login = async () => {};
    const unknown = setup(["/pi", "login", "x", "oauth"], { login });
    await unknown.run();
    expect(unknown.out[0]).toEqual({ type: "failed", message: "Unknown provider x" });

    const method = setup(["/pi", "login", "zed", "oauth"], { login });
    await method.run();
    expect(method.out[0]).toEqual({ type: "failed", message: "Zed has no account sign-in login" });
  });
});
