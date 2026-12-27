import { describe, expect, it } from "vitest";
import {
  isUnsupported,
  UNSUPPORTED_FALLBACK_COPY,
  unsupportedCopy,
} from "../src/components/intent/unsupported";
import { interaction } from "./fixtures";

const RPC_COPY =
  "An extension opened a terminal-only dialog. In RPC mode Pi gave it no answer, so the extension continued without one.";
const LEGACY_TERMINAL_COPY =
  "An extension is showing its own interface in this session's terminal. Open the terminal (pifi tui) to answer it.";
const TERMINAL_COPY = "This dialog can only be answered in the terminal where Pi is running.";

const hostPresentation = {
  t: "section" as const,
  title: "Terminal-only interface requested",
  children: [
    { t: "text" as const, text: RPC_COPY },
    {
      t: "actions" as const,
      actions: [
        { id: "abort", label: "Stop the run", tone: "danger" as const },
        { id: "message", label: "Send a message to Pi", tone: "primary" as const },
      ],
    },
  ],
};

function unsupported(patch = {}) {
  return interaction("int_u", {
    source: { kind: "unsupported_custom", title: null },
    title: "Terminal-only interface requested",
    presentation: hostPresentation,
    state: "unsupported",
    ...patch,
  });
}

describe("unsupported interactions", () => {
  it("reports what the host says, whatever actions an older host offers", () => {
    const i = unsupported();
    expect(isUnsupported(i)).toBe(true);
    expect(unsupportedCopy(i)).toBe(RPC_COPY);
  });

  it("normalizes legacy terminal descriptions", () => {
    const i = unsupported({
      presentation: { t: "section", children: [{ t: "text", text: LEGACY_TERMINAL_COPY }] },
    });
    expect(unsupportedCopy(i)).toBe(TERMINAL_COPY);
  });

  it("uses new terminal descriptions and a neutral fallback for missing text", () => {
    const terminal = unsupported({ presentation: { t: "text", text: TERMINAL_COPY } });
    expect(unsupportedCopy(terminal)).toBe(TERMINAL_COPY);
    const blank = unsupported({
      presentation: {
        t: "section",
        children: [
          { t: "text", text: "  " },
          { t: "section", children: [{ t: "actions", actions: [] }] },
        ],
      },
    });
    expect(unsupportedCopy(blank)).toBe(UNSUPPORTED_FALLBACK_COPY);
  });
});
