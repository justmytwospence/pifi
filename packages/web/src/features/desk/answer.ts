import type { Interaction, RuntimeState, TranscriptItem } from "@pifi/protocol";
import type { StreamBuffer } from "../../sync/reduce";
import type { PaletteItem } from "../palette/registry";
import { entityOf } from "./EntityChip";

/** A question put to Ask PiFi from the palette, and where its answer starts in the thread. */
export interface DeskAsk {
  sessionId: string;
  question: string;
  context: string | null;
  /** The newest transcript `order` when it was asked; the answer is everything after. */
  since: number;
}

export interface AnswerParts {
  text: string;
  tools: string[];
  streaming: boolean;
  done: boolean;
}

const TOOL_LINES: Record<string, string> = {
  pifi_overview: "Read PiFi's state",
  pifi_time: "Read the Time ledger",
  pifi_read_session: "Read a session",
  pifi_act: "Took a PiFi action",
  pifi_inbox: "Read its inbox",
};

/** What came after the question: the reply so far, what it looked at, and whether it is over. */
export function answerParts(
  items: TranscriptItem[],
  streams: StreamBuffer[],
  since: number,
  runtime: RuntimeState | undefined,
): AnswerParts {
  const after = items.filter((i) => i.order > since);
  const live = streams.filter((b) => b.order === null || b.order > since);
  const texts = [
    ...after.flatMap((i) => (i.kind === "assistant" ? [i.data.text] : [])),
    ...live.map((b) => b.text),
  ].filter((t) => t !== "");
  const tools = [
    ...new Set(
      after.flatMap((i) => (i.kind === "tool" ? [TOOL_LINES[i.data.name] ?? i.data.name] : [])),
    ),
  ];
  const text = texts.join("\n\n");
  const streaming = live.length > 0 || runtime === "running" || runtime === "starting";
  return { text, tools, streaming, done: !streaming && text !== "" };
}

const LINK = /\[([^\]]+)\]\((\/(?:code|tasks)\/[^)\s]+)\)/g;

/** Keyboard rows under a finished answer: open what it mentions, review approvals, continue. */
export function answerRows(
  parts: AnswerParts,
  pending: Interaction[],
  go: (to: string) => void,
  followUp: () => void,
): PaletteItem[] {
  const rows: PaletteItem[] = [];
  if (parts.done) {
    const seen = new Set<string>();
    for (const m of parts.text.matchAll(LINK)) {
      const href = m[2]!;
      if (!entityOf(href) || seen.has(href)) continue;
      seen.add(href);
      rows.push({
        id: `answer:open:${href}`,
        title: `Open ${m[1]}`,
        group: "Actions",
        run: () => go(href),
      });
    }
    for (const i of pending) {
      rows.push({
        id: `answer:review:${i.id}`,
        title: `Review: ${i.title}`,
        group: "Actions",
        run: () => go(`/ask?interaction=${encodeURIComponent(i.id)}`),
      });
    }
  }
  rows.push(
    {
      id: "answer:follow-up",
      title: "Ask a follow-up",
      group: "Actions",
      keepOpen: true,
      run: followUp,
    },
    {
      id: "answer:continue",
      title: "Continue in Ask PiFi",
      group: "Actions",
      run: () => go("/ask"),
    },
  );
  return rows;
}
