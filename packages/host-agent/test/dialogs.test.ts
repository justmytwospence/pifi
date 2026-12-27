// biome-ignore-all lint/complexity/useLiteralKeys: Exercise private supervisor wiring without starting Pi.
import { EventEmitter } from "node:events";
import { AdapterRegistry, type LoadedAdapter, type ServerAdapter } from "@pifi/adapter-sdk";
import type { ManagedSession, PiDialogRequest, UiResolved } from "@pifi/pi-runtime";
import { type Interaction, type InteractionResponse, PiFiError } from "@pifi/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterCatalog } from "../src/adapters.js";
import { HostDb } from "../src/db/index.js";
import {
  DELIVERY_UNCONFIRMED,
  HOST_ANSWERED,
  INVALID_DIALOG_DIAGNOSTIC,
  portableClaim,
} from "../src/dialogs.js";
import type { CoordinatorLink } from "../src/link.js";
import { silentLogger } from "../src/logger.js";
import { type HostSessionRecord, SessionSupervisor } from "../src/supervisor.js";
import { mockProfile } from "./helpers.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

const declaration = {
  version: 1,
  title: "Allow this change?",
  kind: "approval",
  display: "dock",
  toolCallId: "call-1",
  presentation: {
    t: "actions",
    actions: [
      { id: "allow", label: "Allow" },
      { id: "block", label: "Block" },
    ],
  },
};

const dialog = (id: string, extra: Partial<PiDialogRequest> = {}) =>
  ({
    type: "extension_ui_request",
    id,
    method: "editor",
    title: "Allow this change?",
    ack: 1,
    runtimeId: "runtime",
    portable: declaration,
    ...extra,
  }) as PiDialogRequest;

const confirm = (id: string, extra: Partial<PiDialogRequest> = {}) =>
  ({
    type: "extension_ui_request",
    id,
    method: "confirm",
    title: "Sure?",
    message: "Really?",
    ack: 1,
    runtimeId: "runtime",
    ...extra,
  }) as PiDialogRequest;

const select = (id: string): PiDialogRequest => ({
  type: "extension_ui_request",
  id,
  method: "select",
  title: "Gate",
  options: ["Block", "Allow"],
  ack: 1,
  runtimeId: "runtime",
});

type Delivery = "accepted" | "terminal" | "lost" | "rejected";

/** Stands for `ManagedSession`: only what the dialogs call. */
class Pi extends EventEmitter {
  isAlive = true;
  transport = "terminal";
  remoteDialogs = true;
  nextOrder = 0;
  allocOrder = (from: number) => from;
  pending = new Map<string, PiDialogRequest>();
  delivery: Delivery = "accepted";
  answerTerminal = vi.fn(
    async (id: string, _body: unknown, _attemptId: string): Promise<"accepted" | "closed"> => {
      if (this.delivery === "lost") throw new PiFiError("timeout", DELIVERY_UNCONFIRMED);
      if (this.delivery === "rejected") throw new PiFiError("invalid_request", "Invalid answer");
      if (!this.pending.has(id)) return "closed";
      this.close(id, this.delivery === "accepted" ? "host" : this.delivery);
      return this.delivery === "accepted" ? "accepted" : "closed";
    },
  );
  respondUi = vi.fn(async (id: string) => this.pending.delete(id));
  readDevicePrompt = vi.fn(async (_id: string) => ({
    verificationUri: "https://provider.example/device",
    userCode: "ABCD-EFGH",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));
  get pendingUi() {
    return [...this.pending.values()];
  }
  close(id: string, by: UiResolved["by"]) {
    const request = this.pending.get(id)!;
    this.pending.delete(id);
    this.emit("ui_resolved", { id, by, request });
  }
}

function setup(adapter?: ServerAdapter) {
  const db = new HostDb(":memory:");
  db.migrate();
  cleanup.push(() => db.close());
  const emitted: { type: string; data: any }[] = [];
  const supervisor = new SessionSupervisor({
    db,
    link: { emit: (e: any) => emitted.push(e) } as unknown as CoordinatorLink,
    hostId: "host",
    catalog: { releaseSession: () => {} } as unknown as AdapterCatalog,
    log: silentLogger(),
    pi: () => ({ compatible: true, reason: null }),
  });
  const now = new Date().toISOString();
  const rec: HostSessionRecord = {
    id: "session",
    title: "Session",
    subtitle: null,
    cwd: "/repo",
    workspaceRoot: "/repo",
    projectId: null,
    workspaceId: null,
    runId: null,
    taskId: null,
    dispatchKey: null,
    profile: mockProfile,
    nativeHandle: null,
    runtime: "running",
    runtimeDetail: null,
    controlRevision: 1,
    controlMode: "human",
    origin: "human",
    readOnly: false,
    provenance: "created",
    nextOrder: 0,
    queue: { steering: [], followUp: [] },
    stats: null,
    lastAssistantText: null,
    lastActivityAt: now,
    createdAt: now,
  };
  const pi = new Pi();
  const live = supervisor["newLive"](rec);
  live.ms = pi as unknown as ManagedSession;
  if (adapter) {
    const registry = new AdapterRegistry();
    registry.setAdapters([
      {
        manifest: {
          id: "fixture",
          version: "1.0.0",
          target: { extension: "fixture", versionRange: "*", testedVersions: [] },
          protocolVersion: 1,
          server: "server.mjs",
          webRenderer: null,
          capabilities: ["interactions"],
        },
        tier: "bundled",
        dir: null,
        manifestPath: null,
        webRendererPath: null,
        server: adapter,
      } as LoadedAdapter,
    ]);
    live.adapters = registry.openSession({ sessionId: rec.id, emit: () => {} });
  }
  supervisor["live"].set(rec.id, live);
  supervisor["wire"](live, live.ms);
  const cards = () =>
    db
      .allJson<Interaction>("SELECT json FROM interactions ORDER BY rowid", [])
      .map((card) => card as Interaction);
  const settle = async () => {
    await live.chain;
  };
  const ask = async (request: PiDialogRequest) => {
    pi.pending.set(request.id, request);
    pi.emit("ui_request", request);
    await settle();
    return cards().at(-1)!;
  };
  const answer = (card: Interaction, response: InteractionResponse, revision = card.revision) =>
    supervisor.answer(rec.id, card.id, revision, response, "phone");
  return { supervisor, live, pi, rec, emitted, cards, ask, answer, settle };
}

const allow: InteractionResponse = { kind: "action", actionId: "allow" };

describe("portableClaim", () => {
  it("claims only a declaration that parses", () => {
    expect(portableClaim(dialog("q"))).toMatchObject({
      kind: "portable",
      dialog: { title: "Allow this change?" },
    });
    expect(portableClaim(confirm("q"))).toBeNull();
    expect(portableClaim(dialog("q", { portable: { version: 1 } }))).toBeNull();
  });
});

describe("typed dialogs", () => {
  it("never reaches an adapter, and resolves only after Pi accepted the answer", async () => {
    const claimInteraction = vi.fn(() => {
      throw new Error("must not be asked");
    });
    const { pi, ask, answer, cards, live } = setup({ claimInteraction });
    const card = await ask(dialog("q1"));
    expect(card).toMatchObject({
      state: "pending",
      adapterId: null,
      kind: "approval",
      display: "dock",
      toolCallId: "call-1",
      title: "Allow this change?",
      source: { kind: "extension_ui", method: "editor", piRequestIds: ["q1"] },
    });
    live.adapters = null;
    let during: Interaction | undefined;
    const deliver = pi.answerTerminal.getMockImplementation()!;
    pi.answerTerminal.mockImplementation(async (...args) => {
      during = cards()[0];
      return deliver(...args);
    });
    await expect(answer(card, allow)).resolves.toMatchObject({
      status: "answered",
      interaction: { state: "resolved", resolution: { by: "phone", summary: "Allow" } },
    });
    expect(during?.state).toBe("pending");
    expect(pi.answerTerminal).toHaveBeenCalledWith("q1", allow, expect.any(String));
    expect(claimInteraction).not.toHaveBeenCalled();
    expect(live.claims.size + live.byPiRequest.size).toBe(0);
    // A second answer to the same card reaches nothing.
    await expect(answer(card, allow)).resolves.toMatchObject({ status: "already_answered" });
    expect(pi.answerTerminal).toHaveBeenCalledTimes(1);
  });

  it("refuses a read-only session before forwarding an answer", async () => {
    const { pi, ask, answer, rec, cards } = setup();
    const card = await ask(dialog("q1"));
    rec.readOnly = true;
    await expect(answer(card, allow)).rejects.toMatchObject({ code: "forbidden" });
    expect(pi.answerTerminal).not.toHaveBeenCalled();
    expect(cards()[0]?.state).toBe("pending");
  });

  it("keeps the request pending on an answer the dialog does not take", async () => {
    const { pi, ask, answer, cards } = setup();
    const card = await ask(dialog("q1"));
    for (const bad of [
      { kind: "action", actionId: "always" },
      { kind: "confirm", confirmed: true },
    ] as InteractionResponse[]) {
      await expect(answer(card, bad)).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(pi.answerTerminal).not.toHaveBeenCalled();
    expect(cards()).toMatchObject([{ state: "pending", revision: 1 }]);
  });

  it("makes a declaration it cannot read a local-only wait", async () => {
    const claimInteraction = vi.fn();
    const { pi, ask, answer, cards, emitted, settle } = setup({ claimInteraction });
    const card = await ask(dialog("q1", { portable: { version: 2 } }));
    expect(card).toMatchObject({ state: "unsupported", resolution: null });
    expect(claimInteraction).not.toHaveBeenCalled();
    expect(emitted).toContainEqual(
      expect.objectContaining({
        type: "diagnostic",
        data: expect.objectContaining({ message: INVALID_DIALOG_DIAGNOSTIC }),
      }),
    );
    await expect(answer(card, allow)).rejects.toMatchObject({ code: "invalid_request" });
    pi.close("q1", "terminal");
    await settle();
    expect(cards()).toMatchObject([{ state: "unsupported", resolution: { by: "terminal" } }]);
  });

  it("shows one card per live request, and a new one after a host restart", async () => {
    const { pi, ask, cards, supervisor, settle } = setup();
    await ask(dialog("q1"));
    pi.emit("ui_request", dialog("q1"));
    await settle();
    expect(cards()).toHaveLength(1);
    await ask(dialog("q2", { portable: { version: 2 } }));
    supervisor["expirePending"]("session", "restarted");
    pi.emit("ui_request", dialog("q1"));
    pi.emit("ui_request", dialog("q2", { portable: { version: 2 } }));
    await settle();
    expect(cards().map((c) => c.state)).toEqual(["expired", "expired", "pending", "unsupported"]);
  });

  it("lets the terminal win, before or during delivery", async () => {
    const { pi, ask, answer, settle, live } = setup();
    const first = await ask(dialog("q1"));
    pi.delivery = "terminal";
    await expect(answer(first, allow)).resolves.toMatchObject({
      status: "already_answered",
      interaction: { state: "resolved", resolution: { by: "terminal" } },
    });

    pi.delivery = "accepted";
    const second = await ask(dialog("q2"));
    // Closed, but the event lane has not reached it yet.
    pi.close("q2", "terminal");
    await expect(answer(second, allow)).resolves.toMatchObject({
      status: "already_answered",
      interaction: { resolution: { by: "terminal" } },
    });
    await settle();
    expect(live.closedRequests.size).toBe(0);
    expect(pi.answerTerminal).toHaveBeenCalledTimes(1);
  });

  it("reports an unconfirmed delivery as a conflict, and retries it under one attempt", async () => {
    const { pi, ask, answer, cards } = setup();
    const card = await ask(dialog("q1"));
    pi.delivery = "lost";
    await expect(answer(card, allow)).rejects.toMatchObject({
      code: "conflict",
      message: DELIVERY_UNCONFIRMED,
      details: { interaction: { state: "pending" } },
    });
    expect(pi.answerTerminal).toHaveBeenCalledTimes(1);
    pi.delivery = "accepted";
    await expect(answer(card, allow)).resolves.toMatchObject({ status: "answered" });
    const [first, retry] = pi.answerTerminal.mock.calls;
    expect(retry![2]).toBe(first![2]);
    expect(cards()).toHaveLength(1);
  });

  it("credits a late receipt to the host, not to the second answer", async () => {
    const { pi, ask, answer } = setup();
    const card = await ask(dialog("q1"));
    pi.delivery = "lost";
    await expect(answer(card, allow)).rejects.toMatchObject({ code: "conflict" });
    // What the runtime does when the connector says the request closed for this host.
    pi.answerTerminal.mockImplementation(async (id) => {
      pi.close(id, "host");
      return "closed";
    });
    await expect(answer(card, { kind: "action", actionId: "block" })).resolves.toMatchObject({
      status: "already_answered",
      interaction: { state: "resolved", resolution: { by: "host", summary: HOST_ANSWERED } },
    });
    const [first, second] = pi.answerTerminal.mock.calls;
    expect(second![2]).not.toBe(first![2]);
  });

  it("expires a question Pi withdrew or that outlived Pi", async () => {
    const { pi, ask, cards, settle, live } = setup();
    await ask(dialog("q1"));
    await ask(dialog("q2"));
    pi.close("q1", "pi");
    pi.close("q2", "exit");
    await settle();
    expect(cards()).toMatchObject([
      { state: "expired", resolution: { by: "pi" } },
      { state: "expired", resolution: { by: "pi" } },
    ]);
    expect(live.claims.size + live.byPiRequest.size).toBe(0);
  });
});

describe("acknowledged and queued answers to standard dialogs", () => {
  const sequenced: ServerAdapter = {
    claimInteraction: (req) =>
      req.method === "select"
        ? {
            title: "Gate",
            presentation: { t: "text", text: "Gate" },
            ownerToolCallId: "call-1",
            toPiResponse: () => ({
              sequence: [
                { value: "Block" },
                { match: { method: "input" }, response: { value: "too risky" } },
              ],
            }),
          }
        : undefined,
  };
  const input = (id: string): PiDialogRequest => ({
    type: "extension_ui_request",
    id,
    method: "input",
    title: "Why?",
    ack: 1,
    runtimeId: "runtime",
  });
  const gate = async () => {
    const t = setup(sequenced);
    await t.live.adapters!.onToolStart({ toolCallId: "call-1", name: "t", args: {} });
    return { ...t, card: await t.ask(select("q1")) };
  };

  it("commits after acceptance and keeps the follow-up queued", async () => {
    const { pi, card, answer, ask, live } = await gate();
    await expect(answer(card, allow)).resolves.toMatchObject({ status: "answered" });
    expect(pi.respondUi).not.toHaveBeenCalled();
    expect(await ask(input("q2"))).toMatchObject({ state: "resolved", resolution: { by: "host" } });
    expect(pi.answerTerminal).toHaveBeenLastCalledWith(
      "q2",
      { value: "too risky" },
      expect.any(String),
    );
    expect(live.adapters!.queuedAnswers()).toEqual({});
  });

  it.each([
    ["terminal", "already_answered"],
    ["lost", "conflict"],
    ["rejected", "invalid_request"],
  ] as const)("drops the follow-up when the answer is %s", async (delivery, result) => {
    const { pi, card, answer, live, settle } = await gate();
    pi.delivery = delivery;
    const got = await answer(card, allow).then(
      (r) => r.status,
      (err: PiFiError) => err.code,
    );
    await settle();
    expect(got).toBe(result);
    expect(live.adapters!.queuedAnswers()).toEqual({});
  });

  it("asks the person when a queued answer is not confirmed", async () => {
    const { pi, card, answer, ask } = await gate();
    await answer(card, allow);
    pi.delivery = "lost";
    expect(await ask(input("q2"))).toMatchObject({ state: "pending", title: "Why?" });
    expect(pi.answerTerminal).toHaveBeenCalledTimes(2);
  });

  it("keeps the old write-after-commit order for a Pi that cannot acknowledge", async () => {
    const { pi, ask, answer } = setup({});
    const card = await ask(confirm("c1", { ack: undefined, runtimeId: undefined }));
    await expect(answer(card, { kind: "confirm", confirmed: true })).resolves.toMatchObject({
      status: "answered",
    });
    expect(pi.respondUi).toHaveBeenCalledWith("c1", { confirmed: true });
    expect(pi.answerTerminal).not.toHaveBeenCalled();
  });
});

describe("devicePrompt", () => {
  const signIn = dialog("q1", {
    portable: {
      version: 1,
      title: "Sign in",
      kind: "question",
      display: "dock",
      devicePrompt: true,
      presentation: { t: "actions", actions: [{ id: "stop", label: "Stop" }] },
    },
  });

  it("reads the code of the pending request without storing it", async () => {
    const { ask, supervisor, pi, cards, emitted } = setup();
    const card = await ask(signIn);
    expect(card.devicePrompt).toBe(true);
    await expect(supervisor.devicePrompt("session", card.id, 1)).resolves.toMatchObject({
      userCode: "ABCD-EFGH",
    });
    expect(pi.readDevicePrompt).toHaveBeenCalledWith("q1");
    expect(JSON.stringify([cards(), emitted])).not.toContain("ABCD-EFGH");
  });

  it("refuses a wrong session, a stale revision, and a request that closed meanwhile", async () => {
    const { ask, supervisor, pi, rec } = setup();
    const card = await ask(signIn);
    await expect(supervisor.devicePrompt("other", card.id, 1)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(supervisor.devicePrompt("session", card.id, 2)).rejects.toMatchObject({
      code: "conflict",
    });
    rec.readOnly = true;
    await expect(supervisor.devicePrompt("session", card.id, 1)).rejects.toMatchObject({
      code: "forbidden",
    });
    rec.readOnly = false;
    expect(pi.readDevicePrompt).not.toHaveBeenCalled();
    const read = pi.readDevicePrompt.getMockImplementation()!;
    pi.readDevicePrompt.mockImplementation(async (id) => {
      const prompt = await read(id);
      pi.close(id, "terminal");
      return prompt;
    });
    await expect(supervisor.devicePrompt("session", card.id, 1)).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("has nothing to show for an ordinary dialog or an expired code", async () => {
    const { ask, supervisor, pi } = setup();
    const plain = await ask(dialog("q2"));
    await expect(supervisor.devicePrompt("session", plain.id, 1)).resolves.toBeNull();
    const card = await ask(signIn);
    pi.readDevicePrompt.mockResolvedValueOnce({
      verificationUri: "https://provider.example/device",
      userCode: "OLD",
      expiresAt: new Date(0).toISOString(),
    });
    await expect(supervisor.devicePrompt("session", card.id, 1)).resolves.toBeNull();
  });
});
