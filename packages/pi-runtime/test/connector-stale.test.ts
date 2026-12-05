// @module-tag slow
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { JsonlReader, writeJsonl } from "../src/jsonl.js";
import { ManagedSession } from "../src/session-runtime.js";
import { currentTerminalFingerprint } from "../src/terminal-process.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

/** A fake terminal holder whose extension reports `fingerprint` in its hello. */
async function holder(fingerprint: string | undefined): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "sy-connector-"));
  const path = join(dir, "holder.sock");
  const server: Server = createServer((socket) => {
    JsonlReader.attach(socket, (record) => {
      const rec = record as any;
      if (rec.role === "control") {
        void writeJsonl(socket, {
          type: "extension_hello",
          remoteDialogs: true,
          ...(fingerprint === undefined ? {} : { fingerprint }),
        });
      } else if (rec.type === "get_state") {
        void writeJsonl(socket, {
          type: "response",
          id: rec.id,
          success: true,
          data: { sessionId: "nat-1", sessionFile: "/tmp/nat-1.jsonl", isStreaming: false },
        });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanups.push(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return path;
}

async function session(fingerprint: string | undefined): Promise<ManagedSession> {
  const ms = new ManagedSession({
    sessionId: "ses_fake",
    cwd: tmpdir(),
    title: "Fake",
    transport: "terminal",
    terminalSocket: await holder(fingerprint),
    profile: {
      provider: "mock",
      model: "mock-1",
      thinking: null,
      projectTrust: "ask",
      extraArgs: [],
    },
  });
  cleanups.push(() => void ms.stop({ graceMs: 50, termMs: 100 }));
  await ms.start();
  for (let i = 0; i < 100 && !ms.remoteDialogs; i++) await new Promise((r) => setTimeout(r, 10));
  return ms;
}

const current = currentTerminalFingerprint();

it.skipIf(current === null)("a terminal Pi on this build's extension is current", async () => {
  const ms = await session(current!);
  expect(ms.connectorStale).toBe(false);
});

it.skipIf(current === null)("a terminal Pi on another build's extension is stale", async () => {
  const ms = await session("0000000000000000");
  expect(ms.connectorStale).toBe(true);
});

it.skipIf(current === null)("an extension too old to report a fingerprint is stale", async () => {
  const ms = await session(undefined);
  expect(ms.connectorStale).toBe(true);
});
