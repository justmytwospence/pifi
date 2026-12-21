import type { ToolItemData, TranscriptItem } from "@pifi/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineEntry } from "../src/features/code/model";
import { summarizeWork } from "../src/features/code/model";
import { StepsView } from "../src/features/code/StepsView";
import {
  ExpandedOutputContext,
  TimelineRow,
  ToolRow,
  WorkRow,
} from "../src/features/code/TranscriptItems";

// Server rendering reads the store's initial state, so the density is set here.
const device = vi.hoisted(() => ({
  density: "standard" as "compact" | "standard" | "comfortable",
}));
vi.mock("../src/app/density", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/app/density")>()),
  useDensity: () => device.density,
}));
afterEach(() => {
  device.density = "standard";
});

const at = "2026-01-01T00:00:00Z";
const tool = (patch: Partial<ToolItemData>): ToolItemData => ({
  toolCallId: "call",
  name: "bash",
  status: "ok",
  args: { command: "pnpm test" },
  summary: "bash pnpm test",
  output: "all green",
  startedAt: at,
  durationMs: 2500,
  card: null,
  adapterId: null,
  ...patch,
});
const entry = (item: TranscriptItem): TimelineEntry => ({
  type: "item",
  key: item.id,
  item,
  stream: null,
});
const rest = {
  sessionId: "s",
  interactionReadOnly: null,
  highlightInteractionId: null,
};

describe("transcript rows", () => {
  it("keeps warnings readable without a live MCP capability", () => {
    for (const text of ["tool-gate policy diagnostics: bad config"]) {
      const item: TranscriptItem = {
        id: "n",
        sessionId: "s",
        order: 1,
        at,
        kind: "notice",
        data: { level: "warning", text },
      };
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <TimelineRow entry={entry(item)} {...rest} />
        </MemoryRouter>,
      );
      expect(html).toContain(text.split(":")[0]);
      expect(html).not.toContain(">Reconnect<");
    }
  });
  it("expands ordinary tool details and previews output in expanded mode", () => {
    const data = tool({
      output: Array.from({ length: 15 }, (_, i) => `line ${i + 1} ${"x".repeat(50)}`).join("\\n"),
    });
    const html = renderToStaticMarkup(
      <ExpandedOutputContext.Provider value={true}>
        <ToolRow data={data} stream={null} sessionId="s" />
      </ExpandedOutputContext.Provider>,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("line 15");
    expect(html).not.toContain("line 1</code>");
    expect(html).toContain("Show full output");
    expect(html).toContain('class="tap pifi-activity-target');
  });
  it("keeps adapter cards open without changing the expanded context", () => {
    const html = renderToStaticMarkup(
      <ExpandedOutputContext.Provider value={false}>
        <ToolRow
          data={tool({ card: { t: "text", text: "adapter result" } })}
          stream={null}
          sessionId="s"
        />
      </ExpandedOutputContext.Provider>,
    );
    expect(html).toContain("adapter result");
    expect(html).toContain('aria-expanded="true"');
  });
  it("shows a finished command as one closed line", () => {
    const html = renderToStaticMarkup(<ToolRow data={tool({})} stream={null} sessionId="s" />);
    expect(html).toContain('data-testid="tool-row"');
    expect(html).toContain('data-kind="command"');
    expect(html).toContain(">Ran<");
    expect(html).toContain("pnpm test");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(">3s<");
    expect(html).not.toContain("Arguments");
    expect(html).not.toContain("all green");
    expect(html).not.toContain("failed");
  });
  it("marks a failed call in words", () => {
    const html = renderToStaticMarkup(
      <ToolRow data={tool({ status: "error" })} stream={null} sessionId="s" />,
    );
    expect(html).toContain(">failed<");
    expect(html).toContain('aria-label="Tool bash: Failed"');
  });
  it("keeps the name of a tool it has no verb for and shows edit counts", () => {
    const other = renderToStaticMarkup(
      <ToolRow
        data={tool({ name: "todo", args: { action: "list" } })}
        stream={null}
        sessionId="s"
      />,
    );
    expect(other).toContain(">todo<");
    expect(other).toContain(">list<");
    const edit = renderToStaticMarkup(
      <ToolRow
        data={tool({
          name: "edit",
          args: { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] },
        })}
        stream={null}
        sessionId="s"
      />,
    );
    expect(edit).toContain(">Edited<");
    expect(edit).toContain("+1");
    expect(edit).toContain("−1");
  });
  it("draws your message as a labelled card without a heading", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TimelineRow
          entry={entry({
            id: "u",
            sessionId: "s",
            order: 1,
            at,
            kind: "user",
            data: { text: "Fix the login retry" },
          })}
          {...rest}
        />
      </MemoryRouter>,
    );
    expect(html).toContain("Fix the login retry");
    expect(html).toContain('aria-label="You, ');
    expect(html).not.toContain(">You<");
    expect(html).not.toContain("Show full message");
    const long = renderToStaticMarkup(
      <MemoryRouter>
        <TimelineRow
          entry={entry({
            id: "u",
            sessionId: "s",
            order: 1,
            at,
            kind: "user",
            data: { text: "line\n".repeat(20) },
          })}
          {...rest}
        />
      </MemoryRouter>,
    );
    expect(long).toContain("Show full message");
  });
  it("names Pi only for screen readers", () => {
    const html = renderToStaticMarkup(
      <TimelineRow
        entry={entry({
          id: "a",
          sessionId: "s",
          order: 1,
          at,
          kind: "assistant",
          data: { text: "Done." },
        })}
        {...rest}
      />,
    );
    expect(html).toContain('<span class="sr-only select-none">Pi: </span>');
    expect(html).toContain("Done.");
  });
  it("opens Thought by default only in expanded mode", () => {
    const thought: TranscriptItem = {
      id: "thought",
      sessionId: "s",
      order: 1,
      at,
      kind: "thinking",
      data: { text: "considering carefully" },
    };
    const normal = renderToStaticMarkup(<TimelineRow entry={entry(thought)} {...rest} />);
    const expanded = renderToStaticMarkup(
      <ExpandedOutputContext.Provider value={true}>
        <TimelineRow entry={entry(thought)} {...rest} />
      </ExpandedOutputContext.Provider>,
    );
    expect(normal).not.toContain('open=""');
    expect(expanded).toContain('open=""');
    expect(expanded).toContain('class="tap pifi-activity-target');
  });
  it("folds a turn's work into a sentence", () => {
    const entries = [
      entry({ id: "t1", sessionId: "s", order: 1, at, kind: "tool", data: tool({}) }),
      entry({
        id: "t2",
        sessionId: "s",
        order: 2,
        at,
        kind: "tool",
        data: tool({ toolCallId: "c2", name: "read", args: { path: "a.ts" }, status: "error" }),
      }),
    ];
    const html = renderToStaticMarkup(
      <WorkRow
        entries={entries}
        summary={summarizeWork(entries, null)}
        live={false}
        startAt={null}
        {...rest}
      />,
    );
    expect(html).toContain('data-testid="work-row"');
    expect(html).toContain("Worked for 5s · ran 1 command · read 1 file · 1 failed");
    const live = renderToStaticMarkup(
      <WorkRow
        entries={entries}
        summary={summarizeWork(entries, null)}
        live
        startAt={null}
        {...rest}
      />,
    );
    expect(live).toContain("Working… · ran 1 command");
  });

  const ref = (n: string, w: number | null = 400, h: number | null = 300) => ({
    sha256: n.repeat(64),
    mimeType: "image/png" as const,
    bytes: 10,
    width: w,
    height: h,
  });
  it("stacks a tool's images under its line without a viewport height limit", () => {
    const html = renderToStaticMarkup(
      <ToolRow
        data={tool({ name: "read", media: [ref("a", 500, 2200), ref("b")] })}
        stream={null}
        sessionId="s"
      />,
    );
    expect(html).toContain(`src="/api/sessions/s/media/${"a".repeat(64)}"`);
    expect(html).toContain('alt="Image from read (1 of 2)"');
    expect(html).toContain('alt="Image from read (2 of 2)"');
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("aspect-ratio:500 / 2200");
    expect(html).not.toContain("70svh");
    expect(html).not.toContain("object-cover");
  });
  it("preserves small graphics and handles missing dimensions", () => {
    const html = renderToStaticMarkup(
      <ToolRow
        data={tool({ media: [ref("a", 48, 24), ref("b", null, null)] })}
        stream={null}
        sessionId="s"
      />,
    );
    expect(html).toContain("aspect-ratio:48 / 24;max-width:min(100%, 48px)");
    expect(html.match(/aspect-ratio:/g)).toHaveLength(1);
    expect(html).not.toContain("NaN");
  });
  it("uses the visible attachments to choose the message gallery and counts the rest", () => {
    const user = (data: object): TranscriptItem => ({
      id: "u",
      sessionId: "s",
      order: 1,
      at,
      kind: "user",
      data: { text: "look", ...data },
    });
    const render = (item: TranscriptItem) =>
      renderToStaticMarkup(
        <MemoryRouter>
          <TimelineRow entry={entry(item)} {...rest} />
        </MemoryRouter>,
      );
    const one = render(user({ images: 2, media: [ref("b")] }));
    expect(one).toContain(`/media/${"b".repeat(64)}`);
    expect(one).toContain('alt="Attached image"');
    expect(one).toContain("grid-cols-1");
    expect(one).toContain("1 more image not shown");
    expect(one).not.toContain("height:80px");
    expect(one).not.toContain("object-cover");
    expect(render(user({ images: 1 }))).toContain("1 image attached");
    for (const count of [2, 3]) {
      const html = render(
        user({ images: count, media: [ref("a"), ref("b"), ref("c")].slice(0, count) }),
      );
      expect(html).toContain("grid-cols-2");
      expect(html).toContain(`alt="Attached image (${count} of ${count})"`);
    }
  });
  it("sizes a prompt like its reply and keeps its time out of the flow below it", () => {
    const item: TranscriptItem = {
      id: "u",
      sessionId: "s",
      order: 1,
      at,
      kind: "user",
      data: { text: "why" },
    };
    const meta = () => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <TimelineRow entry={entry(item)} {...rest} />
        </MemoryRouter>,
      );
      expect(html).toContain("text-(length:--pifi-prose-size)");
      return html.match(/data-testid="user-message-meta" class="([^"]*)"/)?.[1] ?? "";
    };
    expect(meta()).toContain("absolute");
    device.density = "compact";
    expect(meta()).toContain("absolute");
    device.density = "comfortable";
    expect(meta()).not.toContain("absolute");
  });
  it("shows what a PiFi agent tool sent and what came back, with no language label", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ToolRow
          data={tool({
            name: "pifi_start_session",
            args: { branch: "fix-login", prompt: "Fix the retry" },
            summary: "pifi_start_session fix-login",
            output: "Started ses_child on fix-login",
            card: { t: "text", text: "opened" },
          })}
          stream={null}
          sessionId="s"
        />
      </MemoryRouter>,
    );
    expect(html).toContain("Fix the retry");
    expect(html).toContain("Started ses_child on fix-login");
    expect(html).not.toContain('text-subtle">fix-login</div>');
  });
  it("shows a finished command's last output lines at Comfortable", () => {
    const data = tool({ output: "a\nb\nc" });
    expect(renderToStaticMarkup(<ToolRow data={data} stream={null} sessionId="s" />)).not.toContain(
      "tool-peek",
    );
    device.density = "comfortable";
    const html = renderToStaticMarkup(<ToolRow data={data} stream={null} sessionId="s" />);
    expect(html).toContain('data-testid="tool-peek"');
    expect(html).toContain("b\nc");
    expect(html).not.toContain(">a\n");
  });
});

describe("the steps reader", () => {
  const entries = [
    entry({ id: "t1", sessionId: "s", order: 1, at, kind: "tool", data: tool({}) }),
    entry({
      id: "t2",
      sessionId: "s",
      order: 2,
      at,
      kind: "tool",
      data: tool({ toolCallId: "c2", name: "read", args: { path: "a.ts" } }),
    }),
  ];
  const work = {
    type: "work" as const,
    key: "work:t1",
    entries,
    summary: summarizeWork(entries, null),
    live: false,
    startAt: null,
  };

  it("offers Inspect steps only where a reader exists", () => {
    const row = (onInspect?: () => void) =>
      renderToStaticMarkup(
        <WorkRow
          entries={entries}
          summary={work.summary}
          live={false}
          startAt={null}
          onInspect={onInspect}
          {...rest}
        />,
      );
    expect(row()).not.toContain("Inspect steps");
    expect(row(() => {})).toContain("Inspect steps");
  });

  it("keeps the row closed while the reader shows its steps, so nothing is drawn twice", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <WorkRow
          entries={entries}
          summary={work.summary}
          live={false}
          startAt={null}
          onInspect={() => {}}
          inspecting
          {...rest}
        />
      </MemoryRouter>,
    );
    expect(html).toContain("Showing steps");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("pnpm test");
  });

  it("draws the run's own rows from the transcript's data", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <StepsView
          work={work}
          sessionId="s"
          interactionReadOnly={null}
          highlightInteractionId={null}
          onClose={() => {}}
        />
      </MemoryRouter>,
    );
    expect(html).toContain('data-testid="steps-view"');
    expect(html).toContain("Close steps");
    expect(html).toContain("pnpm test");
    expect(html).toContain("a.ts");
  });
});
