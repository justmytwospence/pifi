import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  calls: [] as string[],
  pending: [] as { resolve: (v: unknown) => void }[],
}));
vi.mock("../src/sync/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/api")>()),
  apiGet: (path: string) => {
    api.calls.push(path);
    return new Promise((resolve) => api.pending.push({ resolve }));
  },
}));
vi.mock("../src/sync/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sync/cache")>()),
  loadTranscriptCache: async () => null,
}));

const { useSyncStore, streamsForSession } = await import("../src/sync/store");
const { assistant, session } = await import("./fixtures");

const flush = () => new Promise((r) => setTimeout(r, 0));

function live(sessions: ReturnType<typeof session>[]) {
  useSyncStore.getState().reset();
  api.calls.length = 0;
  api.pending.length = 0;
  useSyncStore.setState({
    sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
    connection: { state: "live", attempts: 0 },
  });
}

describe("warmTranscript", () => {
  it("starts the same single read a mounted transcript makes", async () => {
    live([session("ses_a")]);
    const st = useSyncStore.getState();
    st.warmTranscript("ses_a");
    void st.loadTranscript("ses_a");
    st.warmTranscript("ses_a");
    await flush();
    expect(api.calls).toEqual(["/api/sessions/ses_a/transcript"]);
    api.pending[0]!.resolve({ items: [assistant("a1", 1, "hi", "ses_a")], hasMore: false });
    await flush();
    expect(useSyncStore.getState().transcripts.ses_a?.items.map((i) => i.id)).toEqual(["a1"]);
    // Loaded and fresh: a revisit reads nothing.
    useSyncStore.getState().warmTranscript("ses_a");
    await flush();
    expect(api.calls).toHaveLength(1);
  });

  it("reads nothing for unknown, archived or offline sessions", async () => {
    live([session("ses_b", { archivedAt: "2026-01-01T00:00:00Z" })]);
    useSyncStore.getState().warmTranscript("ses_b");
    useSyncStore.getState().warmTranscript("ses_missing");
    useSyncStore.setState({ sessions: { ses_c: session("ses_c") } });
    useSyncStore.getState().setConnection({ state: "reconnecting" });
    useSyncStore.getState().warmTranscript("ses_c");
    await flush();
    expect(api.calls).toEqual([]);
  });

  it("drops a reply that lands after sign-out", async () => {
    live([session("ses_d")]);
    useSyncStore.getState().warmTranscript("ses_d");
    await flush();
    useSyncStore.getState().reset();
    api.pending[0]!.resolve({ items: [assistant("d1", 1, "secret", "ses_d")], hasMore: false });
    await flush();
    expect(useSyncStore.getState().transcripts.ses_d).toBeUndefined();
  });
});

describe("useStreams selection", () => {
  it("another session's fragments leave this session's list equal", () => {
    live([session("ses_a"), session("ses_b")]);
    const st = useSyncStore.getState();
    st.applyStreams([
      { sessionId: "ses_a", itemId: "a", kind: "text", delta: "x", order: 1 },
      { sessionId: "ses_b", itemId: "b", kind: "text", delta: "y", order: 1 },
    ]);
    const before = streamsForSession(useSyncStore.getState().streaming, "ses_a");
    useSyncStore.getState().applyStream({
      sessionId: "ses_b",
      itemId: "b",
      kind: "text",
      delta: "z",
      order: 1,
    });
    const after = streamsForSession(useSyncStore.getState().streaming, "ses_a");
    // Shallow-equal: the same buffers, so a shallow selector keeps its value.
    expect(after).toHaveLength(before.length);
    for (const [i, b] of after.entries()) expect(b).toBe(before[i]);
  });
});
