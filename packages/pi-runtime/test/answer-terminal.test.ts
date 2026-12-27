// @module-tag slow
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PiExit, PiRpcError } from "../src/rpc-process.js";
import { ManagedSession, type UiResolved } from "../src/session-runtime.js";
import { PiTerminalProcess } from "../src/terminal-process.js";
import type { PiUiRequest } from "../src/types.js";

type Command = { type: string; [key: string]: unknown };

/** Only the process boundary is mocked. */
class ProcessStub extends EventEmitter {
  exited: PiExit | null = null;
  sent: Command[] = [];
  answer: (cmd: Command) => Promise<unknown> = async () => ({ status: "accepted" });
  request = vi.fn(async (cmd: Command): Promise<unknown> => {
    if (cmd.type === "get_state")
      return { sessionId: "native", sessionFile: "/tmp/native.jsonl", isStreaming: false };
    this.sent.push(cmd);
    return this.answer(cmd);
  });
}

async function startSession() {
  const proc = new ProcessStub();
  vi.spyOn(PiTerminalProcess, "start").mockResolvedValue(proc as unknown as PiTerminalProcess);
  const session = new ManagedSession({
    sessionId: "ses_1",
    newNativeSessionId: "native",
    transport: "terminal",
    cwd: "/tmp",
    title: "Answers",
    profile: { provider: null, model: null, thinking: null, projectTrust: "ask", extraArgs: [] },
  });
  await session.start();
  const resolved: UiResolved[] = [];
  session.on("ui_resolved", (r) => resolved.push(r));
  return { session, proc, resolved };
}

const confirm: PiUiRequest = {
  type: "extension_ui_request",
  id: "q1",
  method: "confirm",
  title: "Sure?",
  message: "",
  ack: 1,
  runtimeId: "rt",
} as PiUiRequest;
const portable = {
  type: "extension_ui_request",
  id: "p1",
  method: "editor",
  title: "Allow?",
  ack: 1,
  runtimeId: "rt",
  portable: { version: 1 },
} as PiUiRequest;
const lost = () => Promise.reject(new PiRpcError("answer_ui", "no answer", "timeout"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ManagedSession.answerTerminal", () => {
  it("resolves once on acceptance, and never re-adds a replayed request", async () => {
    const { session, proc, resolved } = await startSession();
    proc.emit("ui_request", confirm);
    expect(session.runtime).toBe("waiting_input");
    await expect(session.answerTerminal("q1", { confirmed: true }, "a1")).resolves.toBe("accepted");
    expect(proc.sent).toEqual([
      {
        type: "answer_ui",
        requestId: "q1",
        attemptId: "a1",
        runtimeId: "rt",
        answer: { confirmed: true },
      },
    ]);
    expect(resolved).toMatchObject([{ id: "q1", by: "host" }]);
    expect(session.runtime).toBe("idle");
    proc.emit("ui_request", confirm);
    expect(session.pendingUi).toEqual([]);
    // A caller's retry is looked up, not sent again.
    await expect(session.answerTerminal("q1", { confirmed: true }, "a1")).resolves.toBe("accepted");
    expect(proc.sent.map((c) => c.type)).toEqual(["answer_ui", "answer_status"]);
    expect(resolved).toHaveLength(1);
  });

  it("reports the winning side for a closed dialog", async () => {
    const { session, proc, resolved } = await startSession();
    proc.emit("ui_request", confirm);
    proc.answer = async () => ({ status: "closed", by: "terminal" });
    await expect(session.answerTerminal("q1", { confirmed: true }, "a1")).resolves.toBe("closed");
    expect(resolved).toMatchObject([{ id: "q1", by: "terminal" }]);
    await expect(session.answerTerminal("nope", { confirmed: true }, "a2")).resolves.toBe("closed");
  });

  it("looks up a lost acknowledgement once and throws when it stays unknown", async () => {
    const { session, proc, resolved } = await startSession();
    proc.emit("ui_request", confirm);
    proc.answer = async (cmd) => (cmd.type === "answer_ui" ? lost() : { status: "accepted" });
    await expect(session.answerTerminal("q1", { confirmed: true }, "a1")).resolves.toBe("accepted");
    expect(proc.sent.map((c) => c.type)).toEqual(["answer_ui", "answer_status"]);
    expect(resolved).toHaveLength(1);

    for (const status of ["pending", "unknown", "lost"]) {
      proc.sent = [];
      proc.emit("ui_request", { ...confirm, id: status } as PiUiRequest);
      proc.answer = async (cmd) =>
        cmd.type === "answer_ui" || status === "lost" ? lost() : { status };
      await expect(session.answerTerminal(status, { confirmed: true }, "a")).rejects.toMatchObject({
        code: "timeout",
      });
      expect(proc.sent.map((c) => c.type)).toEqual(["answer_ui", "answer_status"]);
    }
    expect(session.pendingUi.map((r) => r.id)).toEqual(["pending", "unknown", "lost"]);
  });

  it("does not look up Pi's refusal and keeps the dialog pending", async () => {
    const { session, proc } = await startSession();
    proc.emit("ui_request", confirm);
    proc.answer = () => Promise.reject(new PiRpcError("answer_ui", "Invalid answer", "rejected"));
    await expect(session.answerTerminal("q1", { confirmed: true }, "a1")).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(proc.sent).toHaveLength(1);
    expect(session.pendingUi).toHaveLength(1);
  });

  it("keeps portable dialogs typed and refuses legacy connectors", async () => {
    const { session, proc } = await startSession();
    proc.emit("ui_request", portable);
    await expect(session.respondUi("p1", { value: "yes" })).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(session.answerTerminal("p1", { value: "yes" }, "a")).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(proc.sent).toEqual([]);
    await session.answerTerminal("p1", { cancelled: true }, "a");
    expect(proc.sent[0]).toMatchObject({ answer: { kind: "cancel" } });
    proc.emit("ui_request", { ...confirm, id: "old", ack: undefined } as PiUiRequest);
    await expect(session.answerTerminal("old", { confirmed: true }, "a")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
  });

  it("reads a device prompt only for a still-pending portable dialog", async () => {
    const { session, proc } = await startSession();
    const prompt = {
      verificationUri: "https://example.com/device",
      userCode: "ABCD",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    proc.answer = async () => ({ prompt });
    await expect(session.readDevicePrompt("p1")).resolves.toBeNull();
    proc.emit("ui_request", portable);
    await expect(session.readDevicePrompt("p1")).resolves.toEqual(prompt);
    proc.answer = async () => {
      proc.emit("ui_closed", { id: "p1", by: "terminal" });
      return { prompt };
    };
    await expect(session.readDevicePrompt("p1")).resolves.toBeNull();
  });
});

describe("ManagedSession stream ids", () => {
  const uuid = "0b9c4f4e-6c1e-4a4a-9d0c-3a1f6a2b7c10";
  const message = { role: "assistant", content: [{ type: "text", text: "Hello" }] };

  it("keeps the connector's id for a session that attached mid-message", async () => {
    const { session, proc } = await startSession();
    const ids: string[] = [];
    session.on("stream", (d) => ids.push(d.itemId));
    session.on("item", (item) => ids.push(item.id));
    proc.emit("event", {
      type: "message_update",
      pifiMessageId: uuid,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
    });
    proc.emit("event", { type: "message_end", pifiMessageId: uuid, message });
    proc.emit("event", { type: "message_end", pifiMessageId: uuid, message });
    expect(ids).toEqual([`itm_${uuid}_0`, `itm_${uuid}_0`, `itm_${uuid}_0`]);
    expect(session.nextOrder).toBe(1);
  });

  it("allocates ids as before without a valid token", async () => {
    const { session, proc } = await startSession();
    const ids: string[] = [];
    session.on("item", (item) => ids.push(item.id));
    for (const pifiMessageId of [undefined, "../x"]) {
      proc.emit("event", { type: "message_start", pifiMessageId, message });
      proc.emit("event", { type: "message_end", pifiMessageId, message });
    }
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => !id.includes("x/"))).toBe(true);
  });
});

describe("PiTerminalProcess portable negotiation", () => {
  let dir: string;
  let server: Server;
  let proc: PiTerminalProcess | null = null;
  afterEach(() => {
    proc?.detach();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("enables only capable connectors and carries portable requests apart from editors", async () => {
    dir = mkdtempSync(join(tmpdir(), "sy-neg-"));
    const lines: any[] = [];
    let socket!: Socket;
    server = createServer((s) => {
      socket = s;
      s.setEncoding("utf8");
      s.on("data", (chunk: string) => {
        for (const line of chunk.split("\n")) if (line) lines.push(JSON.parse(line));
      });
    });
    const path = join(dir, "c.sock");
    await new Promise<void>((r) => server.listen(path, () => r()));
    proc = await PiTerminalProcess.attach(path);
    const requests: PiUiRequest[] = [];
    proc.on("ui_request", (r) => requests.push(r));
    await vi.waitFor(() => expect(socket).toBeDefined());
    const send = (record: object) => socket.write(`${JSON.stringify(record)}\n`);
    send({ type: "extension_hello", runtimeId: "old" });
    send({ type: "extension_hello", runtimeId: "rt", portableUi: 1 });
    send({
      type: "portable_ui_request",
      id: "p",
      ack: 1,
      runtimeId: "rt",
      portable: { title: "T" },
    });
    send({ type: "extension_ui_request", id: "e", method: "editor", title: "E", portable: {} });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]).toEqual({
      type: "extension_ui_request",
      id: "p",
      method: "editor",
      title: "T",
      ack: 1,
      runtimeId: "rt",
      portable: { title: "T" },
    });
    expect(requests[1]).not.toHaveProperty("portable");
    await vi.waitFor(() =>
      expect(lines.filter((l) => l.type === "enable_portable_ui")).toMatchObject([
        { runtimeId: "rt" },
      ]),
    );
  });
});
