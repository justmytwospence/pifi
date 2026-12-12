import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAgentChannel } from "../src/bridge/agent-channel.js";
import { createMessageDelivery } from "../src/bridge/message-delivery.js";

function fixture() {
  const sent: any[] = [];
  const entries: any[] = [];
  let draft = "";
  let dialog = false;
  let idle = false;
  let clock = 0;
  const ctx = {
    sessionManager: {
      getSessionId: () => "native",
      getSessionFile: () => null,
      getBranch: () => entries,
      getEntries: () => entries,
    },
    ui: { getEditorText: () => draft },
    isIdle: () => idle,
  };
  const channel = createAgentChannel({
    send: (r) => {
      sent.push(r);
      return true;
    },
    getContext: () => ctx,
    appendEntry: () => {},
    mode: "terminal",
    getCapabilities: () => ({
      agentTools: true,
      messageDelivery: true,
      editorDraftGuard: true,
      toolPolicy: true,
    }),
    policyRequired: false,
  });
  channel.onConnect();
  let bindingId = "b1";
  let sequence = 0;
  const send = async (method: string, args: any) => {
    const requestId = String(++sequence);
    channel.receive({
      type: "bridge.command",
      requestId,
      runtimeId: channel.runtimeId,
      nativeSessionId: "native",
      bindingId,
      method,
      args,
    });
    await vi.waitFor(() => expect(sent.some((r) => r.requestId === requestId)).toBe(true));
    return sent.find((r) => r.requestId === requestId);
  };
  const configure = async (binding: string) => {
    bindingId = binding;
    await send("configure", {
      version: 1,
      sessionId: "session",
      runtimeId: channel.runtimeId,
      nativeSessionId: "native",
      bindingId,
      features: ["agentRequests.v1", "policies.v1"],
      coordinatorConnected: true,
      policyRequired: false,
      sessionUrl: null,
    });
  };
  const handlers = new Map<string, ((event: any) => void)[]>();
  const pi = {
    sendMessage: vi.fn(),
    on: (name: string, fn: (event: any) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
    },
  };
  const emit = (name: string, event: object = {}) => {
    for (const fn of handlers.get(name) ?? []) fn({ type: name, ...event });
  };
  const delivery = createMessageDelivery(pi, {
    channel,
    getContext: () => ctx,
    isDialogOpen: () => dialog,
    mode: "terminal",
    now: () => clock,
  });
  // The session starts working: a run is active and Pi is not idle.
  emit("agent_start");
  const offer = {
    deliveryId: "message",
    kind: "message",
    text: "header",
    mode: "steer",
    holdUntil: new Date(10000).toISOString(),
  };
  const offerHash = createHash("sha256")
    .update(
      JSON.stringify([1, offer.deliveryId, offer.kind, offer.text, offer.mode, offer.holdUntil]),
    )
    .digest("hex");
  const attempt = { id: randomUUID(), runtimeId: channel.runtimeId, nativeSessionId: "native" };
  return {
    channel,
    delivery,
    pi,
    offer,
    offerHash,
    attempt,
    send,
    configure,
    entries,
    emit,
    setDraft: (v: string) => {
      draft = v;
    },
    setDialog: (v: boolean) => {
      dialog = v;
    },
    setIdle: (v: boolean) => {
      idle = v;
    },
    setClock: (v: number) => {
      clock = v;
    },
  };
}

describe("message delivery", () => {
  it("holds drafts, retries once, and deduplicates after binding rotation", async () => {
    const f = fixture();
    await f.configure("b1");
    f.setIdle(true);
    f.setDraft(" ");
    expect(
      (
        await f.send("delivery.accept", {
          offer: f.offer,
          offerHash: f.offerHash,
          attempt: f.attempt,
        })
      ).result,
    ).toMatchObject({ state: "held", reason: "draft", safeToRetry: true });
    f.setDraft("");
    await f.configure("b2");
    expect(
      (
        await f.send("delivery.accept", {
          offer: f.offer,
          offerHash: f.offerHash,
          attempt: f.attempt,
        })
      ).result,
    ).toMatchObject({ state: "queued", safeToRetry: false });
    expect(
      (
        await f.send("delivery.accept", {
          offer: f.offer,
          offerHash: f.offerHash,
          attempt: { ...f.attempt, id: randomUUID() },
        })
      ).result.state,
    ).toBe("queued");
    expect(f.pi.sendMessage).toHaveBeenCalledTimes(1);
    f.delivery.close();
    f.channel.close();
  });
  it("does not hold a working session for a draft: the message goes into its turn", async () => {
    const f = fixture();
    await f.configure("b1");
    f.setDraft("half a thought");
    const accepted = await f.send("delivery.accept", {
      offer: f.offer,
      offerHash: f.offerHash,
      attempt: f.attempt,
    });
    expect(accepted.result.state).toBe("queued");
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      deliverAs: "steer",
    });
    f.delivery.close();
    f.channel.close();
  });
  it("starts a turn on an idle session once the hold expires, instead of only appending", async () => {
    const f = fixture();
    await f.configure("b1");
    f.setIdle(true);
    f.setDraft("left for ten minutes");
    const args = { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.accept", args)).result).toMatchObject({ state: "held" });
    expect(f.pi.sendMessage).not.toHaveBeenCalled();
    f.setClock(10_000);
    await f.send("delivery.accept", args);
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      triggerTurn: true,
    });
    f.delivery.close();
    f.channel.close();
  });
  it("holds past expiry while a dialog is open on an idle session, then starts a turn", async () => {
    const f = fixture();
    await f.configure("b1");
    f.setIdle(true);
    f.setDialog(true);
    f.setClock(10_000);
    const args = { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.accept", args)).result).toMatchObject({
      state: "held",
      reason: "dialog",
    });
    expect(f.pi.sendMessage).not.toHaveBeenCalled();
    f.setDialog(false);
    await f.send("delivery.accept", args);
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      triggerTurn: true,
    });
    f.delivery.close();
    f.channel.close();
  });
  it("keeps a message for a compacting session with no run, then starts a turn on it", async () => {
    const f = fixture();
    await f.configure("b1");
    // A manual compaction: Pi is not idle, but no run would take a steer or follow-up, and Pi
    // would only append it.
    f.emit("agent_settled", { aborted: false });
    f.setIdle(false);
    const args = { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.accept", args)).result).toMatchObject({
      state: "queued",
      safeToRetry: false,
    });
    expect(f.pi.sendMessage).not.toHaveBeenCalled();
    f.setIdle(true);
    await vi.waitFor(() =>
      expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        triggerTurn: true,
      }),
    );
    expect((await f.send("delivery.accept", args)).result.state).toBe("queued");
    expect(f.pi.sendMessage).toHaveBeenCalledOnce();
    f.delivery.close();
    f.channel.close();
  });
  it("gives a message kept during compaction to the next run as a steer", async () => {
    const f = fixture();
    await f.configure("b1");
    f.emit("agent_settled", { aborted: false });
    f.setIdle(false);
    await f.send("delivery.accept", { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt });
    expect(f.pi.sendMessage).not.toHaveBeenCalled();
    f.emit("agent_start");
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      deliverAs: "steer",
    });
    f.delivery.close();
    f.channel.close();
  });
  it("steers a run that is compacting inside it: the run takes the message after", async () => {
    const f = fixture();
    await f.configure("b1");
    f.setIdle(false);
    await f.send("delivery.accept", {
      offer: f.offer,
      offerHash: f.offerHash,
      attempt: f.attempt,
    });
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      deliverAs: "steer",
    });
    f.delivery.close();
    f.channel.close();
  });
  it("gives a message Stop dropped from Pi's queue to the next run, starting none", async () => {
    const f = fixture();
    await f.configure("b1");
    const args = { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.accept", args)).result.state).toBe("queued");
    expect(f.pi.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      deliverAs: "steer",
    });
    // Stop: Pi's clearQueue drops the custom message, and the run settles without it.
    f.setIdle(true);
    f.emit("agent_settled", { aborted: true });
    // A Stop is not undone: no turn starts for it; the next run takes it.
    await new Promise((r) => setTimeout(r, 600));
    expect(f.pi.sendMessage).toHaveBeenCalledTimes(1);
    f.setIdle(false);
    f.emit("agent_start", {});
    await vi.waitFor(() => expect(f.pi.sendMessage).toHaveBeenCalledTimes(2));
    expect(f.pi.sendMessage.mock.calls[1]).toEqual([
      f.pi.sendMessage.mock.calls[0][0],
      { deliverAs: "steer" },
    ]);
    const status = { deliveryId: f.offer.deliveryId, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.status", status)).result.state).toBe("queued");
    f.entries.push({
      type: "custom_message",
      id: "entry",
      message: {
        customType: "pifi-inbox",
        details: {
          version: 1,
          deliveryId: f.offer.deliveryId,
          offerHash: f.offerHash,
          attemptId: f.attempt.id,
        },
      },
    });
    expect((await f.send("delivery.status", status)).result.state).toBe("appended");
    f.emit("agent_settled", { aborted: false });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.pi.sendMessage).toHaveBeenCalledTimes(2);
    f.delivery.close();
    f.channel.close();
  });
  it("does not give a queued message again once its run took it", async () => {
    const f = fixture();
    await f.configure("b1");
    await f.send("delivery.accept", { offer: f.offer, offerHash: f.offerHash, attempt: f.attempt });
    f.entries.push({
      type: "custom_message",
      id: "entry",
      message: {
        customType: "pifi-inbox",
        details: {
          version: 1,
          deliveryId: f.offer.deliveryId,
          offerHash: f.offerHash,
          attemptId: f.attempt.id,
        },
      },
    });
    f.setIdle(true);
    f.emit("agent_settled", { aborted: false });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.pi.sendMessage).toHaveBeenCalledOnce();
    f.delivery.close();
    f.channel.close();
  });
  it("proves not_seen only for the same runtime and rejects changed offers", async () => {
    const f = fixture();
    await f.configure("b1");
    await f.configure("b2");
    const args = { deliveryId: f.offer.deliveryId, offerHash: f.offerHash, attempt: f.attempt };
    expect((await f.send("delivery.status", args)).result).toMatchObject({
      state: "not_seen",
      proof: "live_memory",
      safeToRetry: true,
    });
    expect(
      (await f.send("delivery.status", { ...args, attempt: { ...f.attempt, runtimeId: "old" } }))
        .result,
    ).toMatchObject({ state: "uncertain", proof: "none", safeToRetry: false });
    expect(
      (
        await f.send("delivery.accept", {
          offer: { ...f.offer, text: "changed" },
          offerHash: f.offerHash,
          attempt: f.attempt,
        })
      ).error.code,
    ).toBe("conflict");
    f.delivery.close();
    f.channel.close();
  });
  it("fences delayed accepts from an old binding", async () => {
    const f = fixture();
    await f.configure("b1");
    const accept = f.send("delivery.accept", {
      offer: f.offer,
      offerHash: f.offerHash,
      attempt: f.attempt,
    });
    await f.configure("b2");
    expect((await accept).error.code).toBe("conflict");
    expect(f.pi.sendMessage).not.toHaveBeenCalled();
    f.delivery.close();
    f.channel.close();
  });
  it("recognizes native entries outside the active branch", async () => {
    const f = fixture();
    await f.configure("b1");
    f.entries.push({
      type: "custom_message",
      id: "entry",
      message: {
        customType: "pifi-inbox",
        details: {
          version: 1,
          deliveryId: f.offer.deliveryId,
          offerHash: f.offerHash,
          attemptId: "old",
        },
      },
    });
    expect(
      (
        await f.send("delivery.status", {
          deliveryId: f.offer.deliveryId,
          offerHash: f.offerHash,
          attempt: f.attempt,
        })
      ).result,
    ).toMatchObject({ state: "appended", proof: "native_entry", entryId: "entry" });
    f.delivery.close();
    f.channel.close();
  });
});
