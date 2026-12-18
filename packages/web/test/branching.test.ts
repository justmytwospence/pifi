import type { Host, Session } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { canNavigate } from "../src/features/code/branching";
import { canUseTerminal } from "../src/features/code/surface";

describe("tree navigation eligibility", () => {
  const host = {
    connectivity: "connected",
    capabilities: { terminal: true, treeNavigation: true, sessionControls: true },
  } as Host;
  const held = { terminal: true, readOnly: false } as Session;
  const launched = { ...held, launch: "terminal" } as Session;

  it("allows held sessions, including ones started with pifi run", () => {
    expect(canNavigate(held, host)).toBe(true);
    expect(canNavigate(launched, host)).toBe(true);
    expect(canUseTerminal(launched, host)).toBe(true);
  });

  it("rejects RPC (and an older row's enrolled), read-only and unsupported hosts", () => {
    const enrolled = {
      terminal: false,
      external: { client: null },
      treeNavigation: true,
      readOnly: false,
    } as Session;
    expect(canNavigate(enrolled, host)).toBe(false);
    expect(canNavigate({ ...held, terminal: false }, host)).toBe(false);
    expect(canNavigate({ ...held, readOnly: true }, host)).toBe(false);
    expect(canNavigate(held, undefined)).toBe(false);
    expect(canNavigate(held, { capabilities: { treeNavigation: true } })).toBe(false);
    expect(canNavigate(held, { capabilities: { sessionControls: true } })).toBe(false);
  });
});
