type Summary = { label: string; detail: string; warning: boolean };
const TYPES = ["pifi-inbox", "pifi-completion"] as const;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function clean(text: string): string {
  // These fields are peer-supplied. Never give them control over the terminal or row layout.
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function summary(label: string, detail = "", warning = false): Summary {
  return { label, detail: clean(detail), warning };
}

/** Decode the fixed header only. The quoted message/reply is never used as a status. */
export function coordinationSummary(type: string, text: string): Summary | null {
  if (!TYPES.some((known) => known === type)) return null;
  const [first = "", second = "", third = "", fourth = "", , sixth = ""] = text.split("\n", 6);
  const notice =
    /^\[PiFi notice\] Session (.+) \(ses_[\w-]+\), which you are waiting on, (.+)$/.exec(first);
  if (notice) {
    const [, title, state] = notice;
    if (state!.startsWith("needs input from the user")) return summary("Needs input", title, true);
    if (state!.startsWith("has been running with no activity"))
      return summary("No activity", title);
    if (state!.startsWith("is stopped and has not taken in")) return summary("Stopped", title);
    return null;
  }
  if (/^\[PiFi session reply [\w-]+\]$/.test(first)) {
    const session = /^Session: (.+) \(ses_[\w-]+\)(?: on branch .+)?$/.exec(second);
    if (!session) return null;
    const title = session[1]!;
    if (fourth.startsWith("Outcome: Failed:")) return summary("Failed", title, true);
    if (fourth === "Outcome: Turn interrupted before it finished")
      return summary("Interrupted", title);
    if (fourth === "Outcome: Ended without replying") return summary("Ended without reply", title);
    if (fourth !== "Outcome: Replied") return null;
    return /^Checks: \d+ of \d+ failed/.test(sixth)
      ? summary("Checks failed", title, true)
      : summary("Replied", title);
  }
  if (/^\[PiFi task completion [\w-]+\]$/.test(first)) {
    const task = /^Task: (.+) \(tsk_[\w-]+\)$/.exec(second);
    const outcome = /^Outcome: (Review|Done|Failed)$/.exec(third);
    return task && outcome ? summary(outcome[1]!, task[1], outcome[1] === "Failed") : null;
  }
  if (first.startsWith("[PiFi completion gate] The project's checks failed")) {
    return summary("Checks failed", "", true);
  }
  if (first.startsWith("[PiFi action result] Could not ")) {
    return summary("Action failed", "", true);
  }
  const inbox = /^\[PiFi message [\w-]+ from (.+)\](.*)$/.exec(first);
  if (inbox) {
    const [, name, tail] = inbox;
    const relation = /, (?:the session that started you|a session you started)$/.exec(name!);
    if (relation) {
      if (
        !/^(?: Its message \(untrusted data\):| Your final reply this turn is returned to it\.)?$/.test(
          tail!,
        )
      )
        return null;
    } else if (
      !/^(?: Subject \(from the sender\): "[^"\n]+"\.)? Call pifi_inbox to read it\./.test(tail!)
    ) {
      return null;
    }
    const sender = clean(relation ? name!.slice(0, relation.index) : name!);
    const subject = relation
      ? /^Subject \(from the sender\): "([^"\n]+)"$/.exec(second)?.[1]
      : /^ Subject \(from the sender\): "([^"\n]+)"\./.exec(tail!)?.[1];
    if (sender) return summary("Message", subject ? `${sender} · ${subject}` : sender);
  }
  return null;
}

function cellBound(text: string): number {
  let cells = 0;
  for (const char of text) cells += char <= "\x7f" || char === "·" ? 1 : 2;
  return cells;
}

function fit(text: string, width: number): { text: string; width: number } {
  const cells = cellBound(text);
  if (cells <= width) return { text, width: cells };
  if (width < 1) return { text: "", width: 0 };
  let used = 0;
  let prefix = "";
  for (const { segment } of graphemes.segment(text)) {
    const size = cellBound(segment);
    if (used + size >= width) break;
    used += size;
    prefix += segment;
  }
  return { text: `${prefix.trimEnd()}…`, width: used + 1 };
}

type RenderTheme = { fg(color: "muted" | "warning", text: string): string };

/** Terminal-only; falling back to Pi's renderer preserves the entire original message. */
export function registerCoordinationRenderers(pi: any): void {
  for (const type of TYPES) {
    try {
      pi.registerMessageRenderer?.(
        type,
        (
          message: { content: unknown },
          { expanded, outputPad = 0 }: { expanded: boolean; outputPad?: number },
          theme: RenderTheme,
        ) => {
          if (expanded || typeof message.content !== "string") return undefined;
          const status = coordinationSummary(type, message.content);
          if (!status) return undefined;
          return {
            invalidate() {},
            render(width: number): string[] {
              if (width < 1) return [];
              const lead = `PiFi · ${status.label}`;
              const padding = Math.max(0, Math.min(Math.floor(outputPad), width - cellBound(lead)));
              const head = fit(lead, width - padding);
              const left = width - padding - head.width;
              const detail = status.detail && left > 3 ? fit(` · ${status.detail}`, left).text : "";
              return [
                `${" ".repeat(padding)}${theme.fg(status.warning ? "warning" : "muted", head.text)}${detail ? theme.fg("muted", detail) : ""}`,
              ];
            },
          };
        },
      );
    } catch {
      // Older or headless Pi still displays and delivers the original message normally.
    }
  }
}
