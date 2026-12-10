import type {
  AgentSessionExcerpt,
  ReadAgentSession,
  Session,
  TranscriptItem,
} from "@pifi/protocol";
import type { Store } from "../store.js";

const ITEM_CHARS = 2_000;
/** A reply is what a reader comes for (a returned reply points here for its full text). */
const ASSISTANT_CHARS = 16_000;
const EXCERPT_BYTES = 32 * 1024;
const TOOL_OUTPUT_CHARS = 300;
const SCAN_ITEMS = 400;

type Entry = AgentSessionExcerpt["items"][number];

function entryOf(item: TranscriptItem): Entry | null {
  if (item.kind === "assistant") {
    return { kind: item.kind, text: item.data.text.slice(0, ASSISTANT_CHARS), at: item.at };
  }
  if (item.kind === "user") {
    return { kind: item.kind, text: item.data.text.slice(0, ITEM_CHARS), at: item.at };
  }
  if (item.kind === "tool") {
    const head = item.data.summary ? `${item.data.name}: ${item.data.summary}` : item.data.name;
    const out = item.data.output.slice(0, TOOL_OUTPUT_CHARS);
    return {
      kind: "tool",
      text: `${head} [${item.data.status}]${out ? `\n${out}` : ""}`.slice(0, ITEM_CHARS),
      at: item.at,
    };
  }
  return null;
}

/**
 * The newest entries of a session's transcript, oldest first. Reads the store directly: no
 * presence, unread or attention state is touched, and nothing is refreshed from the host.
 */
export function readSessionExcerpt(
  store: Store,
  session: Session,
  args: Pick<ReadAgentSession, "limit" | "query">,
): AgentSessionExcerpt {
  const { items } = store.listItems(session.id, { limit: SCAN_ITEMS });
  const needle = args.query?.toLowerCase();
  const matching: Entry[] = [];
  for (const item of [...items].reverse()) {
    const entry = entryOf(item);
    if (!entry) continue;
    if (needle && !entry.text.toLowerCase().includes(needle)) continue;
    matching.push(entry);
    if (matching.length >= args.limit) break;
  }
  let truncated = matching.length >= args.limit && items.length > 0;
  // `matching` is newest first: drop the oldest until the excerpt fits.
  let bytes = 0;
  const kept: Entry[] = [];
  for (const entry of matching) {
    bytes += Buffer.byteLength(JSON.stringify(entry));
    if (bytes > EXCERPT_BYTES) {
      truncated = true;
      // Never return nothing: the newest entry alone is cut to fit.
      if (kept.length === 0) {
        kept.push({
          ...entry,
          text: Buffer.from(entry.text)
            .subarray(0, EXCERPT_BYTES - 1024)
            .toString(),
        });
      }
      break;
    }
    kept.push(entry);
  }
  return {
    sessionId: session.id,
    title: session.title,
    runtime: session.runtime,
    items: kept.reverse(),
    truncated,
  };
}
