import { describe, expect, it } from "vitest";
import {
  createOscFilter,
  isProgramStatusReply,
  PROGRAM_STATUS_REPLY,
  parseProgramStatusBody,
  programStatusSequence,
  terminalProgramStatus,
} from "../src/program-status.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("parseProgramStatusBody", () => {
  it("parses the spec's examples", () => {
    expect(
      parseProgramStatusBody(
        "state=blocked:kind=permission:app=terraform:msg=QXBwbHkgMyB0byBhZGQsIDEgdG8gY2hhbmdlLCAwIHRvIGRlc3Ryb3k/",
      ),
    ).toEqual({
      root: {
        state: "blocked",
        kind: "permission",
        app: "terraform",
        msg: "Apply 3 to add, 1 to change, 0 to destroy?",
      },
    });
    expect(parseProgramStatusBody("state=working:app=brew:msg=SW5zdGFsbGluZyB1cGRhdGVz")).toEqual({
      root: { state: "working", app: "brew", msg: "Installing updates" },
    });
    expect(
      parseProgramStatusBody(
        "state=blocked:kind=auth:app=brew:msg=UGFzc3dvcmQgcmVxdWlyZWQgdG8gaW5zdGFsbCB1cGRhdGVz",
      ),
    ).toEqual({
      root: {
        state: "blocked",
        kind: "auth",
        app: "brew",
        msg: "Password required to install updates",
      },
    });
    expect(parseProgramStatusBody("state=done:app=brew:msg=VXBncmFkZWQgMTIgcGFja2FnZXM=")).toEqual({
      root: { state: "done", app: "brew", msg: "Upgraded 12 packages" },
    });
  });

  it("answers the query, clears, and ignores child records", () => {
    expect(parseProgramStatusBody("?")).toBe("query");
    expect(parseProgramStatusBody("state=clear")).toEqual({ root: null });
    expect(parseProgramStatusBody("state=working:id=build")).toBeNull();
  });

  it("skips malformed pairs, ignores unknown keys, and lets the last value win", () => {
    expect(parseProgramStatusBody("junk: =x:state=idle:Bad=1:app=a b:future=1")).toEqual({
      root: { state: "idle" },
    });
    expect(parseProgramStatusBody("state=working:state=done")).toEqual({
      root: { state: "done" },
    });
    expect(parseProgramStatusBody(" state = idle ")).toEqual({ root: { state: "idle" } });
  });

  it("ignores reports without a known state", () => {
    expect(parseProgramStatusBody("app=x")).toBeNull();
    expect(parseProgramStatusBody("state=sleeping")).toBeNull();
  });

  it("discards reports that break a limit or carry bad text", () => {
    expect(parseProgramStatusBody(`state=idle:${"a".repeat(17)}=1`)).toBeNull();
    expect(parseProgramStatusBody(`state=idle:x=${"a".repeat(4100)}`)).toBeNull();
    expect(parseProgramStatusBody(`state=idle:msg=${b64("a".repeat(2049))}`)).toBeNull();
    expect(parseProgramStatusBody("state=idle:msg=a.b")).toBeNull();
    expect(parseProgramStatusBody("state=idle:msg=abc")).toBeNull();
    expect(parseProgramStatusBody(`state=idle:msg=${b64("two\nlines")}`)).toBeNull();
    expect(
      parseProgramStatusBody(`state=idle:msg=${Buffer.from([0xff, 0xfe]).toString("base64")}`),
    ).toBeNull();
  });

  it("disarms direction overrides and clips long messages", () => {
    expect(parseProgramStatusBody(`state=idle:msg=${b64("a\u202Eb")}`)).toEqual({
      root: { state: "idle", msg: "ab" },
    });
    const long = parseProgramStatusBody(`state=idle:msg=${b64("x".repeat(400))}`);
    expect(long !== "query" && long?.root?.msg?.length).toBe(300);
  });

  it("keeps kind only with blocked, and only known kinds", () => {
    expect(parseProgramStatusBody("state=working:kind=auth")).toEqual({
      root: { state: "working" },
    });
    expect(parseProgramStatusBody("state=blocked:kind=other")).toEqual({
      root: { state: "blocked" },
    });
  });
});

describe("programStatusSequence", () => {
  it("round-trips through the parser", () => {
    for (const s of [
      { state: "blocked", kind: "auth", app: "pi", msg: "Sign in — ünïcode" },
      { state: "working", app: "pi" },
      { state: "idle" },
    ] as const) {
      const seq = programStatusSequence(s);
      expect(seq.startsWith("\x1b]7501;")).toBe(true);
      expect(seq.endsWith("\x1b\\")).toBe(true);
      expect(parseProgramStatusBody(seq.slice(7, -2))).toEqual({ root: s });
    }
    expect(programStatusSequence({ state: "clear" })).toBe("\x1b]7501;state=clear\x1b\\");
    expect(programStatusSequence({ state: "idle", msg: "a\nb" })).toBe(
      `\x1b]7501;state=idle:msg=${b64("a b")}\x1b\\`,
    );
  });

  it("recognizes the support reply", () => {
    expect(isProgramStatusReply(PROGRAM_STATUS_REPLY)).toBe(true);
    expect(isProgramStatusReply("\x1b]7501;?:states=idle,working\x07")).toBe(true);
    expect(isProgramStatusReply("\x1b[?62c")).toBe(false);
  });
});

describe("createOscFilter", () => {
  const report = "\x1b]7501;state=working\x1b\\";
  const stream = `a${report}b\x1b]0;title\x07c\x1b[31md\x1b]7501;?\x07e\x1b]7501;state=idle\x1bXf`;
  const expected = "ab\x1b]0;title\x07c\x1b[31mde\x1bXf";

  it("removes reports with either terminator and keeps other sequences", () => {
    expect(createOscFilter(7501)(stream)).toBe(expected);
  });

  it("gives the same output wherever the stream is split", () => {
    for (let i = 0; i <= stream.length; i++) {
      for (let j = i; j <= stream.length; j += 7) {
        const f = createOscFilter(7501);
        const out = f(stream.slice(0, i)) + f(stream.slice(i, j)) + f(stream.slice(j));
        expect(out, `split at ${i},${j}`).toBe(expected);
      }
    }
  });

  it("stops dropping after 8192 characters without a terminator", () => {
    const f = createOscFilter(7501);
    expect(f(`\x1b]7501;${"x".repeat(8000)}`)).toBe("");
    expect(f("y".repeat(300))).toBe("");
    expect(f("z")).toBe("z");
  });
});

describe("terminalProgramStatus", () => {
  const base = { title: "Fix it", runtime: "idle" };
  it("maps PiFi's session state in order of precedence", () => {
    expect(
      terminalProgramStatus({ ...base, runtime: "failed", runtimeDetail: "boom\nx" }, null),
    ).toEqual({
      state: "error",
      app: "pi",
      msg: "boom",
    });
    expect(terminalProgramStatus({ ...base, runtime: "stopped" }, null)).toBeNull();
    expect(
      terminalProgramStatus(
        { ...base, runtime: "waiting_input", terminalWait: { kind: "auth", message: "x" } },
        "Allow?",
      ),
    ).toEqual({ state: "blocked", kind: "question", app: "pi", msg: "Allow?" });
    expect(
      terminalProgramStatus(
        { ...base, runtime: "running", terminalWait: { kind: "auth", message: "Sign in" } },
        null,
      ),
    ).toEqual({ state: "blocked", kind: "auth", app: "pi", msg: "Sign in" });
    expect(terminalProgramStatus({ ...base, compacting: true, runError: "e" }, null)).toEqual({
      state: "working",
      app: "pi",
      msg: "Fix it",
    });
    expect(terminalProgramStatus({ ...base, runError: "e", unreadSince: "t" }, null)).toEqual({
      state: "error",
      app: "pi",
      msg: "e",
    });
    expect(terminalProgramStatus({ ...base, unreadSince: "t" }, null)).toEqual({
      state: "done",
      app: "pi",
      msg: "Fix it",
    });
    expect(terminalProgramStatus(base, null)).toEqual({ state: "idle", app: "pi" });
    expect(terminalProgramStatus({ ...base, runtime: "waiting_input" }, null)).toEqual({
      state: "blocked",
      kind: "question",
      app: "pi",
    });
  });
});
