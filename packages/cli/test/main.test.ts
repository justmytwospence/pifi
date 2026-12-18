import { describe, expect, it, vi } from "vitest";
import { CliError } from "../src/config.js";
import { exitAfterDrain, main, reportError } from "../src/main.js";
import { stubFetch, testCtx } from "./helpers.js";

const tui = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../src/commands/tui.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/commands/tui.js")>()),
  tuiCommand: async (...args: unknown[]) => void tui.calls.push(args),
}));

describe("reportError", () => {
  it("returns the exit code without printing for a silent CliError", () => {
    const ctx = testCtx(stubFetch({}).fetch);
    expect(reportError(ctx, new CliError("doctor found failures", 1, true))).toBe(1);
    expect(ctx.errors).toEqual([]);
  });

  it("prints other errors with the exit code", () => {
    const ctx = testCtx(stubFetch({}).fetch);
    expect(reportError(ctx, new CliError("boom", 2))).toBe(2);
    expect(ctx.errors).toEqual(["pifi: boom"]);
  });
});

describe("main", () => {
  it("reports subcommand errors and returns the exit code", async () => {
    const ctx = testCtx(stubFetch({}).fetch);
    const code = await main(
      [
        "node",
        "pifi",
        "tasks",
        "list",
        "--state",
        "doing",
        "--coordinator",
        "http://c",
        "--credential",
        "t",
      ],
      ctx,
    );
    expect(code).toBe(1);
    expect(ctx.errors[0]).toMatch(/Unknown state "doing"/);
  });
});

describe("tui", () => {
  it("takes the internal view options, also as `pifi <kind> tui` (older module scripts)", async () => {
    for (const kind of ["herdr", "tmux"]) {
      tui.calls.length = 0;
      const ctx = testCtx(stubFetch({}).fetch);
      const code = await main(
        [
          "node",
          "pifi",
          kind,
          "tui",
          "ses_1",
          "--auto",
          "--no-resume",
          "--workspace",
          "wsp_1",
          "--client",
          "tmux:work@mac",
        ],
        ctx,
      );
      expect(code).toBe(0);
      expect(tui.calls).toHaveLength(1);
      expect(tui.calls[0]![1]).toBe("ses_1");
      expect(tui.calls[0]![2]).toMatchObject({
        auto: true,
        noResume: true,
        workspace: "wsp_1",
        client: "tmux:work@mac",
      });
    }
    tui.calls.length = 0;
    await main(
      ["node", "pifi", "tui", "--client", "herdr:default@mac"],
      testCtx(stubFetch({}).fetch),
    );
    expect(tui.calls[0]![1]).toBeUndefined();
    expect(tui.calls[0]![2]).toMatchObject({ auto: false, client: "herdr:default@mac" });
  });
});

describe("exitAfterDrain", () => {
  it("exits only once stdout and stderr have flushed what was written", () => {
    const pending: Record<string, (() => void) | undefined> = {};
    const stream = (name: string) => ({
      write: ((_chunk: string, cb?: () => void) => {
        pending[name] = cb;
        return false;
      }) as NodeJS.WriteStream["write"],
    });
    const exits: number[] = [];
    exitAfterDrain(3, stream("out"), stream("err"), (code) => exits.push(code));
    pending.out?.();
    expect(exits).toEqual([]);
    pending.err?.();
    expect(exits).toEqual([3]);
  });
});
