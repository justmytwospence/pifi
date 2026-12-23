import { beforeEach, describe, expect, it } from "vitest";
import {
  activateDoc,
  closeDoc,
  closeOtherDocs,
  type DocRef,
  docId,
  docLabels,
  NO_DOCS,
  openDoc,
  replaceDoc,
  scopeHint,
  useDocuments,
  workspaceRelative,
} from "../src/features/code/documents";

const file = (path: string): DocRef => ({ kind: "file", path });
const diff = (path: string, scope = "all"): DocRef => ({ kind: "diff", path, scope });
const ids = (s: { docs: { id: string }[] }) => s.docs.map((d) => d.id);

const media = (sha: string): DocRef => ({
  kind: "media",
  path: `image-${sha.slice(0, 7)}.png`,
  media: { sha256: sha, mimeType: "image/png", bytes: 1, width: 1, height: 1 },
});

describe("media documents", () => {
  it("are keyed by their hash and replace a preview tab like a file", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    expect(docId(media(a))).toBe(`media:${a}`);
    let s = openDoc(NO_DOCS, file("x.ts"), false);
    s = openDoc(s, media(a), false);
    expect(ids(s)).toEqual([`media:${a}`]);
    s = openDoc(s, media(b), true);
    expect(ids(s)).toEqual([`media:${a}`, `media:${b}`]);
  });
});

describe("openDoc", () => {
  it("replaces the preview tab in place", () => {
    let s = openDoc(NO_DOCS, file("a.ts"), false);
    s = openDoc(s, file("b.ts"), false);
    expect(ids(s)).toEqual(["file:b.ts"]);
    expect(s.active).toBe("file:b.ts");
    expect(s.docs[0]!.pinned).toBe(false);
  });

  it("inserts a pinned tab after the active one and keeps the preview", () => {
    let s = openDoc(NO_DOCS, file("a.ts"), true);
    s = openDoc(s, file("b.ts"), true);
    s = openDoc(s, file("c.ts"), false);
    expect(ids(s)).toEqual(["file:a.ts", "file:b.ts", "file:c.ts"]);
    s = activateDoc(s, "file:a.ts");
    s = openDoc(s, file("d.ts"), true);
    expect(ids(s)).toEqual(["file:a.ts", "file:d.ts", "file:b.ts", "file:c.ts"]);
  });

  it("keeps one tab per file and counts each line asked for", () => {
    const at = (line: number): DocRef => ({ kind: "file", path: "a.ts", line });
    expect(docId(at(4))).toBe("file:a.ts");
    let s = openDoc(NO_DOCS, at(4), false);
    expect(s.docs[0]).toMatchObject({ ref: file("a.ts"), reveal: { line: 4, n: 1 } });
    s = openDoc(s, at(4), false);
    expect(s.docs[0]!.reveal).toEqual({ line: 4, n: 2 });
    const plain = openDoc(s, file("a.ts"), false);
    expect(plain.docs).toBe(s.docs);
    s = openDoc(s, at(9), true);
    expect(ids(s)).toEqual(["file:a.ts"]);
    expect(s.docs[0]).toMatchObject({ pinned: true, reveal: { line: 9, n: 3 } });
    expect(openDoc(openDoc(NO_DOCS, at(4), false), file("b.ts"), false).docs[0]!.reveal).toBe(
      undefined,
    );
  });

  it("appends when the chat is showing", () => {
    let s = openDoc(NO_DOCS, file("a.ts"), true);
    s = openDoc(s, file("b.ts"), true);
    s = activateDoc(s, null);
    s = openDoc(s, file("c.ts"), true);
    expect(ids(s)).toEqual(["file:a.ts", "file:b.ts", "file:c.ts"]);
  });

  it("activates and pins a tab that is already open", () => {
    let s = openDoc(NO_DOCS, file("a.ts"), false);
    s = activateDoc(s, null);
    s = openDoc(s, file("a.ts"), true);
    expect(s.active).toBe("file:a.ts");
    expect(s.docs[0]!.pinned).toBe(true);
    expect(s.docs).toHaveLength(1);
  });

  it("tells a file from its diff and one scope from another", () => {
    expect(docId(file("a.ts"))).not.toBe(docId(diff("a.ts")));
    expect(docId(diff("a.ts", "uncommitted"))).not.toBe(docId(diff("a.ts")));
  });
});

describe("closeDoc", () => {
  const three = () => {
    let s = openDoc(NO_DOCS, file("a"), true);
    s = openDoc(s, file("b"), true);
    return openDoc(s, file("c"), true);
  };
  it("shows the tab to the right, then the left, then the chat", () => {
    let s = activateDoc(three(), "file:b");
    s = closeDoc(s, "file:b");
    expect(s.active).toBe("file:c");
    s = closeDoc(s, "file:c");
    expect(s.active).toBe("file:a");
    s = closeDoc(s, "file:a");
    expect(s).toEqual({ docs: [], active: null });
  });
  it("keeps the shown tab when another closes", () => {
    const s = closeDoc(three(), "file:a");
    expect(s.active).toBe("file:c");
    expect(ids(s)).toEqual(["file:b", "file:c"]);
  });
  it("ignores an unknown tab", () => {
    const s = three();
    expect(closeDoc(s, "nope")).toBe(s);
  });
  it("closes the others", () => {
    const s = closeOtherDocs(three(), "file:b");
    expect(ids(s)).toEqual(["file:b"]);
    expect(s.active).toBe("file:b");
  });
});

describe("replaceDoc", () => {
  it("swaps in place and keeps the pin", () => {
    let s = openDoc(NO_DOCS, diff("a.ts"), true);
    s = openDoc(s, diff("z.ts"), true);
    s = replaceDoc(s, "diff:all:a.ts", diff("b.ts"));
    expect(ids(s)).toEqual(["diff:all:b.ts", "diff:all:z.ts"]);
    expect(s.docs[0]!.pinned).toBe(true);
    expect(s.active).toBe("diff:all:b.ts");
  });
  it("shows the tab that already has the new file", () => {
    let s = openDoc(NO_DOCS, diff("a.ts"), true);
    s = openDoc(s, diff("b.ts"), true);
    s = replaceDoc(s, "diff:all:b.ts", diff("a.ts"));
    expect(ids(s)).toEqual(["diff:all:a.ts", "diff:all:b.ts"]);
    expect(s.active).toBe("diff:all:a.ts");
  });
});

describe("labels", () => {
  it("strips the workspace and a leading ./", () => {
    expect(workspaceRelative("/ws/src/a.ts", "/ws")).toBe("src/a.ts");
    expect(workspaceRelative("./src/a.ts", "/ws")).toBe("src/a.ts");
    expect(workspaceRelative("src/a.ts", null)).toBe("src/a.ts");
  });
  it("names the folder of files that share a name", () => {
    let s = openDoc(NO_DOCS, file("src/index.ts"), true);
    s = openDoc(s, file("docs/index.ts"), true);
    s = openDoc(s, file("README.md"), true);
    s = openDoc(s, file("index.ts"), true);
    const labels = docLabels(s.docs);
    expect(labels.get("file:src/index.ts")).toEqual({ name: "index.ts", hint: "src" });
    expect(labels.get("file:docs/index.ts")).toEqual({ name: "index.ts", hint: "docs" });
    expect(labels.get("file:index.ts")).toEqual({ name: "index.ts", hint: "/" });
    expect(labels.get("file:README.md")).toEqual({ name: "README.md", hint: null });
  });
  it("does not name the folder for a file and its own diff", () => {
    let s = openDoc(NO_DOCS, file("src/a.ts"), true);
    s = openDoc(s, diff("src/a.ts"), true);
    expect(docLabels(s.docs).get("file:src/a.ts")!.hint).toBeNull();
  });
  it("shortens a diff scope", () => {
    expect(scopeHint("all")).toBeNull();
    expect(scopeHint("uncommitted")).toBe("uncommitted");
    expect(scopeHint("a".repeat(40))).toBe("aaaaaaa");
  });
});

describe("useDocuments", () => {
  beforeEach(() => useDocuments.getState().clear());
  it("leaves the maximized view when the chat comes back", () => {
    const st = useDocuments.getState();
    st.open("s1", file("a.ts"), true);
    st.setMaximized("s1", true);
    expect(useDocuments.getState().maximizedSessionId).toBe("s1");
    useDocuments.getState().activate("s1", null);
    expect(useDocuments.getState().maximizedSessionId).toBe(null);
  });
  it("maximizes one session only, so another branch keeps its list", () => {
    const st = useDocuments.getState();
    st.open("s1", file("a.ts"), true);
    st.open("s2", file("b.ts"), true);
    st.setMaximized("s1", true);
    // Showing the chat in another session leaves this one maximized.
    useDocuments.getState().activate("s2", null);
    expect(useDocuments.getState().maximizedSessionId).toBe("s1");
    useDocuments.getState().setMaximized("s2", false);
    expect(useDocuments.getState().maximizedSessionId).toBe("s1");
  });
  it("forgets everything on clear (sign-out)", () => {
    const st = useDocuments.getState();
    st.open("s1", file("a.ts"), true);
    st.setInMain("s1", true);
    st.setMaximized("s1", true);
    useDocuments.getState().clear();
    expect(useDocuments.getState()).toMatchObject({
      sessions: {},
      maximizedSessionId: null,
      inMain: {},
    });
  });
  it("leaves it when the last tab closes", () => {
    const st = useDocuments.getState();
    st.open("s1", file("a.ts"), true);
    st.setMaximized("s1", true);
    useDocuments.getState().close("s1", "file:a.ts");
    expect(useDocuments.getState().maximizedSessionId).toBe(null);
    expect(useDocuments.getState().sessions.s1).toEqual({ docs: [], active: null });
  });
  it("keeps sessions apart", () => {
    useDocuments.getState().open("s1", file("a.ts"));
    expect(useDocuments.getState().sessions.s2).toBeUndefined();
  });
});
