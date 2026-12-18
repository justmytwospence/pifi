import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { metaPath, readEnrollMeta } from "../src/bridge/enroll.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function socketWith(meta: unknown): string {
  const d = mkdtempSync(join(tmpdir(), "sy-meta-"));
  dirs.push(d);
  const socket = join(d, "term-0123abcd.sock");
  writeFileSync(metaPath(socket), typeof meta === "string" ? meta : JSON.stringify(meta));
  return socket;
}

describe("readEnrollMeta", () => {
  const meta = {
    pid: 12,
    cwd: "/repo",
    client: null,
    sessionId: "s",
    sessionFile: "/s.jsonl",
    startedAt: "2026-01-01T00:00:00.000Z",
  };

  it("reads the meta beside a holder's socket", () => {
    expect(metaPath("/r/term-0123abcd.sock")).toBe("/r/term-0123abcd.sock.json");
    expect(readEnrollMeta(socketWith(meta))).toEqual(meta);
    expect(readEnrollMeta(socketWith({ ...meta, pane: "w1:p2" }))).toEqual({
      ...meta,
      pane: "w1:p2",
    });
  });

  it("accepts complete meta only", () => {
    expect(readEnrollMeta(socketWith({ ...meta, cwd: "repo" }))).toBeNull();
    expect(readEnrollMeta(socketWith({ ...meta, pid: 0 }))).toBeNull();
    expect(readEnrollMeta(socketWith({ ...meta, pane: 3 }))).toBeNull();
    expect(readEnrollMeta(socketWith("null"))).toBeNull();
    expect(readEnrollMeta(socketWith("{"))).toBeNull();
    expect(readEnrollMeta("/nonexistent/term-0123abcd.sock")).toBeNull();
  });
});
