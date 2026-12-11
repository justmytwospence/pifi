import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { branchSession, forkSessionTo, treeRows } from "../src/pi-session-manager.js";

const msg = (id: string, parentId: string | null, role: string, text: string) => ({
  id,
  parentId,
  type: "message",
  timestamp: "2026-01-01T00:00:00Z",
  message: { role, content: [{ type: "text", text }] },
});
const node = (entry: any, children: any[] = [], label?: string) => ({ entry, children, label });

function fakeSm() {
  const root = msg("u1", null, "user", "hello");
  const a = msg("a1", "u1", "assistant", "hi");
  const hidden = { id: "c1", parentId: "a1", type: "custom", timestamp: "t" };
  const ub = msg("u2", "c1", "user", "x".repeat(300));
  const uc = msg("u3", "a1", "user", "other");
  const tree = [node(root, [node(a, [node(hidden, [node(ub)]), node(uc, [], "tag")])])];
  const setup = { id: "s0", parentId: null, type: "model_change", timestamp: "t" };
  (root as any).parentId = "s0";
  const entries: Record<string, any> = { s0: setup, u1: root, a1: a, c1: hidden, u2: ub, u3: uc };
  return {
    getTree: () => tree,
    getBranch: (from?: string) => {
      const path = [root, a, hidden, ub];
      if (!from) return path;
      const chain: any[] = [];
      for (let e = entries[from]; e; e = e.parentId ? entries[e.parentId] : undefined)
        chain.unshift(e);
      return chain;
    },
    getLeafId: () => "u2",
    getEntry: (id: string) => entries[id],
    createBranchedSession: vi.fn((id: string) => `/tmp/branch-${id}.jsonl`),
  };
}

describe("treeRows", () => {
  it("lists messages with depth, branch and leaf flags", () => {
    const rows = treeRows(fakeSm());
    expect(rows.map((r) => [r.entryId, r.depth, r.parentId])).toEqual([
      ["u1", 0, null],
      ["a1", 1, "u1"],
      ["u2", 2, "a1"],
      ["u3", 2, "a1"],
    ]);
    expect(rows.filter((r) => r.activeBranch).map((r) => r.entryId)).toEqual(["u1", "a1", "u2"]);
    expect(rows.find((r) => r.leaf)?.entryId).toBe("u2");
    expect(rows.find((r) => r.entryId === "u2")!.text).toHaveLength(160);
    expect(rows.find((r) => r.entryId === "u3")!.label).toBe("tag");
  });

  it("walks a chain deeper than the call stack", () => {
    // Tool results and other hidden entries make a long session a very deep chain.
    const depth = 50_000;
    let tree: any[] = [];
    for (let i = depth - 1; i >= 0; i--) {
      const e =
        i === 0
          ? msg("e0", null, "user", "start")
          : { id: `e${i}`, parentId: `e${i - 1}`, type: "custom", timestamp: "t" };
      tree = [node(e, tree)];
    }
    const sm = { getTree: () => tree, getBranch: () => [], getLeafId: () => null };
    expect(treeRows(sm).map((r) => r.entryId)).toEqual(["e0"]);
  });
});

describe("live leaf", () => {
  it("treeRows marks the live leaf's branch active when given one", () => {
    const sm: any = fakeSm();
    let leaf = "u2";
    sm.branch = (id: string) => {
      leaf = id;
    };
    sm.getLeafId = () => leaf;
    sm.getBranch = () => {
      const chain: any[] = [];
      const entries: Record<string, any> = {
        u1: { id: "u1", parentId: null },
        a1: { id: "a1", parentId: "u1" },
        u3: { id: "u3", parentId: "a1" },
        u2: { id: "u2", parentId: "a1" },
      };
      for (let e = entries[leaf]; e; e = e.parentId ? entries[e.parentId] : undefined)
        chain.unshift(e);
      return chain;
    };
    const rows = treeRows(sm, "u3");
    expect(rows.find((r) => r.leaf)?.entryId).toBe("u3");
    expect(rows.filter((r) => r.activeBranch).map((r) => r.entryId)).toEqual(["u1", "a1", "u3"]);
  });

  it("clone branches from the live leaf", async () => {
    const sm = fakeSm();
    const load = async () => ({ open: () => sm });
    await branchSession("/s/x.jsonl", null, false, undefined, load, false, "u3");
    expect(sm.createBranchedSession).toHaveBeenCalledWith("u3");
  });
});

describe("branchSession", () => {
  const load = (sm: any) => async () => ({ open: () => sm });
  it("forks from the parent of a user message and returns its text", async () => {
    const sm = fakeSm();
    const r = await branchSession("/s/x.jsonl", "u3", true, undefined, load(sm), false);
    expect(sm.createBranchedSession).toHaveBeenCalledWith("a1");
    expect(r).toEqual({ sessionFile: "/tmp/branch-a1.jsonl", prefill: "other" });
  });
  it("forking the first message after setup entries writes no file", async () => {
    const sm = fakeSm();
    expect(await branchSession("/s/x.jsonl", "u1", true, undefined, load(sm))).toEqual({
      sessionFile: null,
      prefill: "hello",
    });
    expect(sm.createBranchedSession).not.toHaveBeenCalled();
  });
  it("rejects a non-user entry when forking", async () => {
    await expect(
      branchSession("/s/x.jsonl", "a1", true, undefined, load(fakeSm())),
    ).rejects.toThrow("Pick one of your messages");
  });
  it("clones the leaf when no entry is given", async () => {
    const sm = fakeSm();
    await branchSession("/s/x.jsonl", null, false, undefined, load(sm), false);
    expect(sm.createBranchedSession).toHaveBeenCalledWith("u2");
  });
});

describe("forkSessionTo", () => {
  function dir() {
    const d = mkdtempSync(join(tmpdir(), "pifi-fork-test-"));
    return { d, cleanup: () => rmSync(d, { recursive: true, force: true }) };
  }

  it("refuses a missing source without creating it", async () => {
    const { d, cleanup } = dir();
    try {
      const open = vi.fn();
      const missing = join(d, "missing.jsonl");
      await expect(forkSessionTo(missing, d, undefined, async () => ({ open }))).rejects.toThrow(
        "not saved yet",
      );
      expect(open).not.toHaveBeenCalled();
      expect(existsSync(missing)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("refuses a session without messages", async () => {
    const { d, cleanup } = dir();
    try {
      const src = join(d, "src.jsonl");
      writeFileSync(src, "{}\n");
      const sm = { getLeafId: () => "s0", getBranch: () => [{ type: "model_change" }] };
      await expect(
        forkSessionTo(src, d, undefined, async () => ({ open: () => sm })),
      ).rejects.toThrow("nothing to fork");
    } finally {
      cleanup();
    }
  });

  it("copies the conversation at its leaf into the target folder's sessions", async () => {
    const { d, cleanup } = dir();
    try {
      const src = join(d, "src.jsonl");
      writeFileSync(src, "{}\n");
      const out = join(d, "fork.jsonl");
      const sm = {
        ...fakeSm(),
        createBranchedSession: vi.fn(() => {
          writeFileSync(out, "{}\n");
          return out;
        }),
        getSessionId: () => "new-id",
      };
      const open = vi.fn(() => sm);
      expect(
        await forkSessionTo(src, "/repos/app/.worktrees/x", undefined, async () => ({ open })),
      ).toEqual({
        sessionId: "new-id",
        sessionFile: out,
      });
      expect(open).toHaveBeenCalledWith(src, undefined, "/repos/app/.worktrees/x");
      expect(sm.createBranchedSession).toHaveBeenCalledWith("u2");
    } finally {
      cleanup();
    }
  });

  it("ends the copy at the message that made the tool call, not at a later leaf", async () => {
    const { d, cleanup } = dir();
    try {
      const src = join(d, "src.jsonl");
      writeFileSync(src, "{}\n");
      const out = join(d, "fork.jsonl");
      const call = {
        id: "a2",
        parentId: "u2",
        type: "message",
        timestamp: "t",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "call_spawn", name: "pifi_start_session" }],
        },
      };
      // The source went on after the call: its result, then another turn.
      const later = msg("u4", "a2", "user", "next");
      const base = fakeSm();
      const sm = {
        ...base,
        getBranch: () => [...base.getBranch(), call, later],
        getLeafId: () => "u4",
        createBranchedSession: vi.fn(() => {
          writeFileSync(out, "{}\n");
          return out;
        }),
        getSessionId: () => "new-id",
      };
      const load = async () => ({ open: () => sm });
      await forkSessionTo(src, d, undefined, load, "call_spawn");
      expect(sm.createBranchedSession).toHaveBeenLastCalledWith("a2");
      // Without a tool call (an older coordinator), the leaf.
      await forkSessionTo(src, d, undefined, load);
      expect(sm.createBranchedSession).toHaveBeenLastCalledWith("u4");
    } finally {
      cleanup();
    }
  });

  it("finds the call on another branch after the source rewound, and fails without it", async () => {
    const { d, cleanup } = dir();
    try {
      const src = join(d, "src.jsonl");
      writeFileSync(src, "{}\n");
      const out = join(d, "fork.jsonl");
      const call = {
        id: "a2",
        parentId: "u2",
        type: "message",
        timestamp: "t",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "call_spawn", name: "pifi_start_session" }],
        },
      };
      // The source rewound to u3's branch after the call: its leaf no longer leads through it.
      const base = fakeSm();
      const sm = {
        ...base,
        getBranch: (from?: string) =>
          from === "a2" ? [...base.getBranch(), call] : base.getBranch("u3"),
        getEntries: () => [...base.getBranch(), call, base.getEntry("u3")],
        getLeafId: () => "u3",
        createBranchedSession: vi.fn(() => {
          writeFileSync(out, "{}\n");
          return out;
        }),
        getSessionId: () => "new-id",
      };
      const load = async () => ({ open: () => sm });
      await forkSessionTo(src, d, undefined, load, "call_spawn");
      expect(sm.createBranchedSession).toHaveBeenLastCalledWith("a2");
      sm.createBranchedSession.mockClear();
      await expect(forkSessionTo(src, d, undefined, load, "call_other")).rejects.toThrow(
        "not in the session",
      );
      expect(sm.createBranchedSession).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });
});
