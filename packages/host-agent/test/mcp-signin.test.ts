import { EventEmitter } from "node:events";
import type { PiUiRequest } from "@pifi/pi-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isRedirectUrl, McpSignIns, type SignInProc } from "../src/mcp-signin.js";

class FakeProc extends EventEmitter implements SignInProc {
  settle!: { resolve: () => void; reject: (e: Error) => void };
  prompt = new Promise<void>((resolve, reject) => {
    this.settle = { resolve, reject };
  });
  request = vi.fn(async () => this.prompt);
  respondUi = vi.fn(async () => {});
  close = vi.fn(async () => ({}));
  ui(req: Record<string, unknown>) {
    this.emit("ui_request", { type: "extension_ui_request", id: "u1", ...req } as PiUiRequest);
  }
  url(server = "inoreader") {
    this.ui({
      method: "notify",
      notifyType: "info",
      message: `Sign in to MCP server "${server}" in your browser:\nhttps://auth.example/authorize?x=1`,
    });
    this.ui({ method: "input", id: "in1", title: "Waiting for sign-in", placeholder: "http://" });
  }
}

const REDIRECT = "http://127.0.0.1:43111/callback?code=abc&state=s";

function setup() {
  const procs: FakeProc[] = [];
  const signedIn = vi.fn();
  const flows = new McpSignIns({
    log: { warn: () => {} },
    spawn: async () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    onSignedIn: signedIn,
  });
  return { flows, procs, signedIn };
}

const open: McpSignIns[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((f) => f.closeAll()));
});
const start = (f: McpSignIns, procs: FakeProc[], server = "inoreader", session = "ses_1") => {
  open.push(f);
  const done = f.start({ sessionId: session, cwd: "/tmp", server });
  return { done, ready: async () => vi.waitFor(() => expect(procs.length).toBeGreaterThan(0)) };
};

describe("isRedirectUrl", () => {
  it("accepts only a loopback address carrying the result", () => {
    expect(isRedirectUrl(REDIRECT)).toBe(true);
    expect(isRedirectUrl("http://localhost:1/cb?error=access_denied")).toBe(true);
    expect(isRedirectUrl("http://127.0.0.1:1/cb")).toBe(false);
    expect(isRedirectUrl("https://evil.example/cb?code=1")).toBe(false);
    expect(isRedirectUrl("not a url")).toBe(false);
  });
});

describe("McpSignIns", () => {
  it("waits for the sign-in page, finishes with the pasted address and reports signed in", async () => {
    const { flows, procs, signedIn } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.url();
    const view = await s.done;
    expect(view).toMatchObject({
      server: "inoreader",
      state: "waiting",
      url: "https://auth.example/authorize?x=1",
    });
    expect(procs[0]!.request).toHaveBeenCalledWith(
      { type: "prompt", message: "/mcp login inoreader" },
      0,
    );

    const finishing = flows.complete("ses_1", view.flowId, REDIRECT);
    await vi.waitFor(() =>
      expect(procs[0]!.respondUi).toHaveBeenCalledWith("in1", { value: REDIRECT }),
    );
    procs[0]!.ui({
      method: "notify",
      notifyType: "info",
      message: 'Signed in to MCP server "inoreader" (12 tools).',
    });
    expect((await finishing).state).toBe("signed_in");
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(signedIn).toHaveBeenCalledWith("ses_1", "inoreader");
    expect(procs[0]!.close).toHaveBeenCalled();
  });

  it("refuses an address that is not the loopback redirect", async () => {
    const { flows, procs } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.url();
    const view = await s.done;
    await expect(
      flows.complete("ses_1", view.flowId, "https://example.com/?code=1"),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(procs[0]!.respondUi).not.toHaveBeenCalled();
  });

  it("fails with Pi's error", async () => {
    const { flows, procs, signedIn } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.ui({ method: "notify", notifyType: "error", message: "Sign-in failed: denied" });
    const view = await s.done;
    expect(view).toMatchObject({ state: "failed", message: "Sign-in failed: denied" });
    expect(signedIn).not.toHaveBeenCalled();
    expect(procs[0]!.close).toHaveBeenCalled();
  });

  it("fails when Pi ends the command without an answer", async () => {
    const { flows, procs } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.settle.resolve();
    expect(await s.done).toMatchObject({
      state: "failed",
      message: "Pi ended the sign-in without an answer.",
    });
  });

  it("cancels: answers the dialog, closes the helper", async () => {
    const { flows, procs } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.url();
    const view = await s.done;
    expect(flows.cancel("ses_1", view.flowId).state).not.toBe("starting");
    await vi.waitFor(() =>
      expect(procs[0]!.respondUi).toHaveBeenCalledWith("in1", { cancelled: true }),
    );
    await vi.waitFor(() => expect(procs[0]!.close).toHaveBeenCalled());
    expect(flows.status("ses_1", view.flowId).state).toBe("cancelled");
  });

  it("does not show a flow to another session", async () => {
    const { flows, procs } = setup();
    const s = start(flows, procs);
    await s.ready();
    procs[0]!.url();
    const view = await s.done;
    expect(() => flows.status("ses_2", view.flowId)).toThrow("This sign-in has ended");
    expect(() => flows.status("ses_1", "nope")).toThrow("This sign-in has ended");
  });

  it("a second start for the same server cancels the first", async () => {
    const { flows, procs } = setup();
    const first = start(flows, procs);
    await first.ready();
    procs[0]!.url();
    const v1 = await first.done;
    const second = flows.start({ sessionId: "ses_1", cwd: "/tmp", server: "inoreader" });
    await vi.waitFor(() => expect(procs.length).toBe(2));
    procs[1]!.url();
    const v2 = await second;
    expect(v2.flowId).not.toBe(v1.flowId);
    expect(procs[0]!.close).toHaveBeenCalled();
    expect(flows.status("ses_1", v2.flowId).state).toBe("waiting");
  });
});
