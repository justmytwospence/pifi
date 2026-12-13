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
  const enrolled = {
    terminal: false,
    external: { client: null },
    treeNavigation: true,
    readOnly: false,
  } as Session;

  it("allows held and capable enrolled sessions without enabling terminal relay", () => {
    expect(canNavigate(held, host)).toBe(true);
    expect(canNavigate(enrolled, host)).toBe(true);
    expect(canUseTerminal(enrolled, host)).toBe(false);
  });

  it("rejects old enrolled, RPC, read-only and unsupported hosts", () => {
    expect(canNavigate({ ...enrolled, treeNavigation: undefined }, host)).toBe(false);
    expect(canNavigate({ ...enrolled, external: null }, host)).toBe(false);
    expect(canNavigate({ ...enrolled, readOnly: true }, host)).toBe(false);
    expect(canNavigate(enrolled, undefined)).toBe(false);
    expect(canNavigate(enrolled, { capabilities: { treeNavigation: true } })).toBe(false);
    expect(canNavigate(enrolled, { capabilities: { sessionControls: true } })).toBe(false);
  });
});
