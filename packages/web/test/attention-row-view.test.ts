import type { AttentionItem, Interaction, Project, Session, Task } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { ATTENTION_STATUS } from "../src/components/ui/StatusChip";
import {
  type AttentionLook,
  describeAttentionRow,
  type FamilyAttentionItem,
  GROUP_LABEL,
  type ListedRow,
} from "../src/features/attention/logic";
import { batchSummary } from "./fixtures";

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const attention = (over: Partial<AttentionItem> = {}): FamilyAttentionItem => ({
  id: "att_1",
  sessionId: "ses_1",
  taskId: null,
  projectId: null,
  reason: "needs_input",
  severity: "warning",
  summary: "Pick one",
  interactionId: null,
  deepLink: "/code/ses_1",
  acknowledgedAt: null,
  resolvedAt: null,
  createdAt: ago(2 * 60_000),
  starter: null,
  awaited: false,
  ...over,
});
const rowOf = (item: FamilyAttentionItem): ListedRow<FamilyAttentionItem> => ({
  kind: "item",
  key: item.id,
  group: item.reason,
  item: { ...item, decisions: [] },
});

const project = { id: "prj_1", name: "storefront" } as Project;
const task = { id: "tsk_1", title: "Retry card payments" } as Task;
const session = (title: string) => ({ id: "ses_1", title }) as Session;
const interaction = (over: Record<string, unknown> = {}) =>
  ({ id: "int_1", title: "  How many retries?  ", state: "pending", ...over }) as Interaction;

const look = (
  over: Partial<Record<"project" | "task" | "session" | "interaction", unknown>> = {},
) =>
  ({
    project: () => over.project,
    task: () => over.task,
    session: () => over.session,
    interaction: () => over.interaction,
  }) as AttentionLook;

describe("describeAttentionRow: an item", () => {
  it("prefers the interaction's trimmed title, then the task's, the session's, the summary", () => {
    const item = attention({ interactionId: "int_1", taskId: "tsk_1" });
    const all = { task, session: session("Session title"), interaction: interaction() };
    expect(describeAttentionRow(rowOf(item), look(all)).title).toBe("How many retries?");
    expect(
      describeAttentionRow(rowOf(item), look({ ...all, interaction: interaction({ title: " " }) }))
        .title,
    ).toBe("Retry card payments");
    expect(
      describeAttentionRow(rowOf(item), look({ session: session("Session title") })).title,
    ).toBe("Session title");
    expect(describeAttentionRow(rowOf(item), look()).title).toBe("Pick one");
  });

  it("names the project, task and session in the meta, or PiFi", () => {
    const item = attention({ taskId: "tsk_1", projectId: "prj_1" });
    expect(
      describeAttentionRow(rowOf(item), look({ project, task, session: session("Other") })).meta,
    ).toBe("storefront · Retry card payments · Other");
    // A session titled like the task is not said twice.
    expect(
      describeAttentionRow(rowOf(item), look({ project, task, session: session(task.title) })).meta,
    ).toBe("storefront · Retry card payments");
    expect(describeAttentionRow(rowOf(attention()), look()).meta).toBe("PiFi");
  });

  it("adds when it was dismissed to the meta, and ages the row from its creation", () => {
    const item = attention({ acknowledgedAt: ago(3 * 3_600_000) });
    const view = describeAttentionRow(rowOf(item), look({ project }));
    expect(view.meta).toBe("storefront · Dismissed 3 hours ago");
    expect(view.time).toBe("2 minutes ago");
  });

  it("takes its glyph from the reason", () => {
    expect(describeAttentionRow(rowOf(attention({ reason: "failed" })), look()).status).toBe(
      ATTENTION_STATUS.failed,
    );
  });

  it("opens its session, at the interaction when it names one", () => {
    expect(describeAttentionRow(rowOf(attention()), look()).sessionPath).toBe("/code/ses_1");
    expect(
      describeAttentionRow(rowOf(attention({ interactionId: "int_1" })), look()).sessionPath,
    ).toBe("/code/ses_1?interaction=int_1");
    expect(
      describeAttentionRow(rowOf(attention({ sessionId: null })), look()).sessionPath,
    ).toBeNull();
  });

  it("can be dismissed until acknowledged, and cleared unless an interaction is pending", () => {
    const open = describeAttentionRow(rowOf(attention({ interactionId: "int_1" })), look());
    expect(open).toMatchObject({ canDismiss: true, canClear: true });
    const pending = describeAttentionRow(
      rowOf(attention({ interactionId: "int_1" })),
      look({ interaction: interaction({ state: "pending" }) }),
    );
    expect(pending.canClear).toBe(false);
    const answered = describeAttentionRow(
      rowOf(attention({ interactionId: "int_1", acknowledgedAt: ago(1000) })),
      look({ interaction: interaction({ state: "answered" }) }),
    );
    expect(answered).toMatchObject({ canDismiss: false, canClear: true });
  });
});

describe("describeAttentionRow: a batch", () => {
  const batch = batchSummary("bat_1", { queuedCount: 3 });
  const row = (children: Extract<ListedRow<FamilyAttentionItem>, { kind: "batch" }>["children"]) =>
    ({
      kind: "batch",
      key: "batch:bat_1",
      group: "needs_input",
      seedId: "bat_1",
      batch,
      children,
    }) as ListedRow<FamilyAttentionItem>;

  it("is named by its automation, counts what waits and cannot be swiped", () => {
    const lead = attention({ reason: "failed", createdAt: ago(5 * 60_000) });
    const view = describeAttentionRow(
      row([{ kind: "item", key: lead.id, item: { ...lead, decisions: [] } }]),
      look(),
    );
    expect(view.title).toMatch(/^Weekday work · /);
    expect(view.meta).toBe("1 needs you · 3 queued");
    expect(view.time).toBe("5 minutes ago");
    expect(view.status).toBe(ATTENTION_STATUS.failed);
    expect(view).toMatchObject({ sessionPath: null, canDismiss: false, canClear: false });
  });
});

describe("GROUP_LABEL", () => {
  it("labels the plans group and the reasons", () => {
    expect(GROUP_LABEL("plans")).toBe("Plans to review");
    expect(GROUP_LABEL("needs_input")).toBe(ATTENTION_STATUS.needs_input.label);
  });
});
