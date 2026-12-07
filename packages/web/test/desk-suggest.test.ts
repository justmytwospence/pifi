import type { TranscriptItem } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { lastExchange } from "../src/features/desk/lastExchange";
import { askSuggestions } from "../src/features/desk/suggestions";
import { askItems } from "../src/features/palette/ask";

const ctx = { label: "pifi / sync", href: "/code/s1" };
const at = "2026-11-01T10:00:00.000Z";
const user = (order: number, text: string) =>
  ({ id: `u${order}`, sessionId: "a", order, at, kind: "user", data: { text } }) as TranscriptItem;
const notice = (order: number) =>
  ({
    id: `n${order}`,
    sessionId: "a",
    order,
    at,
    kind: "notice",
    data: { level: "info", text: "[PiFi wake]" },
  }) as TranscriptItem;

describe("askSuggestions", () => {
  it("puts page questions first, then general ones, at most five", () => {
    const onSession = askSuggestions("/code/s1", ctx);
    expect(onSession.slice(0, 3)).toEqual([
      "Why is this stuck?",
      "What else touches the same files?",
      "Summarize what happened here",
    ]);
    expect(onSession).toHaveLength(5);
    expect(askSuggestions("/board", null)[0]).toBe("What's blocked, and on what?");
    expect(askSuggestions("/attention", null)[0]).toBe("What should I deal with first?");
    expect(askSuggestions("/queue", null)[0]).toBe("Why is anything waiting?");
    expect(askSuggestions("/tasks/t1", ctx)[0]).toBe("Where does this task stand?");
  });

  it("offers only general questions on other pages, without repeats", () => {
    const other = askSuggestions("/settings/hosts", null);
    expect(other).toEqual([
      "What needs me right now?",
      "What happened since yesterday?",
      "Which hosts are offline?",
    ]);
    expect(new Set(askSuggestions("/automations", null)).size).toBe(4);
    // A session page without context (an Ask PiFi session, say) gets no session questions.
    expect(askSuggestions("/code/s1", null)).toEqual(other);
  });
});

describe("lastExchange", () => {
  it("is the newest user message with the page prefix removed, not a wake notice", () => {
    const items = [user(1, "old"), user(3, "About [pifi / sync](/code/s1): why stuck?"), notice(5)];
    expect(lastExchange(items)).toEqual({ question: "why stuck?", since: 3 });
    expect(lastExchange([notice(1)])).toBeNull();
    expect(lastExchange([])).toBeNull();
  });
});

describe("askItems suggestions", () => {
  it("lists suggestions for an empty question, asking with the page as context", () => {
    const sent: unknown[][] = [];
    const items = askItems("", ctx, (...a) => sent.push(a), ["Why is this stuck?"]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Why is this stuck?",
      subtitle: "about: pifi / sync",
      keepOpen: true,
    });
    items[0]!.run();
    expect(sent).toEqual([
      ["About [pifi / sync](/code/s1): Why is this stuck?", "Why is this stuck?", "pifi / sync"],
    ]);
    expect(askItems("", null, () => {})[0]!.id).toBe("ask:hint");
  });
});
