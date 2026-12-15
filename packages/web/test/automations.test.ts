import { type Automation, AutomationInput, type Occurrence } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import { runNowMessage } from "../src/features/automations/controls";
import {
  type AutomationDraft,
  applicableStages,
  changeDeliver,
  curlExample,
  describeCron,
  describeCronOrRaw,
  describeTrigger,
  draftFromAutomation,
  draftToInput,
  emptyDraft,
  fieldForPath,
  isoToLocalInput,
  localInputToIso,
  mergeOccurrences,
  newDraft,
  normalizeHistory,
  PRESETS,
  presetDraft,
  RUN_BATCH_HELP,
  RUN_BATCH_LABEL,
  startsBatch,
  summarizeAutomation,
  validateCron,
  validateDraft,
  validateTimezone,
  weekdaysText,
} from "../src/features/automations/describe";

describe("describeCron", () => {
  it.each([
    ["0 9 * * 1-5", "Every weekday at 09:00"],
    ["30 8 * * *", "Every day at 08:30"],
    ["0 9,17 * * *", "Every day at 09:00 and 17:00"],
    ["*/15 * * * *", "Every 15 minutes"],
    ["* * * * *", "Every minute"],
    ["0 * * * *", "Every hour"],
    ["5 * * * *", "Every hour at :05"],
    ["0 */2 * * *", "Every 2 hours"],
    ["30 */6 * * *", "Every 6 hours at :30"],
    ["0 9 * * 1", "Every Monday at 09:00"],
    ["0 9 * * MON,WED,FRI", "Every Monday, Wednesday and Friday at 09:00"],
    ["0 10 * * 0,6", "Every Saturday and Sunday at 10:00"],
    ["0 0 1 * *", "On the 1st of every month at 00:00"],
    ["0 0 1,15 * *", "On the 1st and 15th of every month at 00:00"],
    ["0 6 2 1,7 *", "On the 2nd of January and July at 06:00"],
    ["*/30 * * * 1-5", "Every 30 minutes on weekdays"],
    ["0 9-17 * * 1-5", "Every hour from 09:00 to 17:00 on weekdays"],
    ["*/10 9-17 * * *", "Every 10 minutes from 09:00 to 17:59"],
    ["0 9 * 12 *", "Every day in December at 09:00"],
    ["0 9 * * 7", "Every Sunday at 09:00"],
  ])("%s -> %s", (expr, expected) => {
    expect(describeCron(expr)).toBe(expected);
  });

  it("appends the timezone", () => {
    expect(describeCron("0 9 * * 1-5", "America/Denver")).toBe(
      "Every weekday at 09:00 (America/Denver)",
    );
  });

  it("returns null for expressions it cannot describe, with a raw fallback", () => {
    expect(describeCron("0 9 1 * 1")).toBeNull();
    expect(describeCron("0 9 L * *")).toBeNull();
    expect(describeCronOrRaw("0 9 1 * 1", "UTC")).toBe("Cron 0 9 1 * 1 (UTC)");
  });
});

describe("validateCron", () => {
  it("accepts valid expressions", () => {
    expect(validateCron("0 9 * * 1-5")).toBeNull();
    expect(validateCron("*/5 0-23/2 1,15 jan-jun sun")).toBeNull();
  });
  it("rejects wrong field counts and out-of-range values", () => {
    expect(validateCron("")).toMatch(/Enter/);
    expect(validateCron("0 9 * *")).toMatch(/5 fields/);
    expect(validateCron("0 9 * * * *")).toMatch(/got 6/);
    expect(validateCron("60 9 * * *")).toMatch(/^Minute: 60 is out of range/);
    expect(validateCron("0 24 * * *")).toMatch(/^Hour/);
    expect(validateCron("0 9 0 * *")).toMatch(/^Day of month/);
    expect(validateCron("0 9 * 13 *")).toMatch(/^Month/);
    expect(validateCron("0 9 * * 8")).toMatch(/^Day of week/);
    expect(validateCron("0 9 * * 5-1")).toMatch(/backwards/);
    expect(validateCron("x 9 * * *")).toMatch(/not a number/);
  });
});

describe("validateTimezone", () => {
  it("checks IANA names", () => {
    expect(validateTimezone("America/Denver")).toBeNull();
    expect(validateTimezone("Not/AZone")).toMatch(/Unknown timezone/);
    expect(validateTimezone("")).toMatch(/Enter/);
  });
});

describe("describeTrigger", () => {
  const fmt = (iso: string) => `<${iso}>`;
  it("summarizes each trigger kind", () => {
    expect(describeTrigger({ kind: "manual" })).toBe("Manual");
    expect(
      describeTrigger({ kind: "once", at: "2026-11-02T16:00:00.000Z" }, { formatDate: fmt }),
    ).toBe("Once at <2026-11-02T16:00:00.000Z>");
    expect(describeTrigger({ kind: "cron", expr: "0 9 * * 1-5", timezone: "UTC" })).toBe(
      "Every weekday at 09:00 (UTC)",
    );
    expect(describeTrigger({ kind: "cron", expr: "0 9 L * *", timezone: "UTC" })).toBe(
      "Cron 0 9 L * * (UTC)",
    );
    expect(describeTrigger({ kind: "webhook" })).toBe("Webhook");
    expect(
      describeTrigger(
        { kind: "dependency", taskId: "t1" },
        { taskTitle: (id) => (id === "t1" ? "Ship it" : undefined) },
      ),
    ).toBe('When "Ship it" is done');
    expect(describeTrigger({ kind: "dependency", taskId: "t9" })).toBe(
      "When a deleted task is done",
    );
  });
});

describe("summarizeAutomation", () => {
  const base = {
    ...emptyDraft({ projectId: "p1", timezone: "America/Denver" }),
    name: "Daily triage",
    triggerKind: "cron" as const,
    cronExpr: "0 9 * * 1-5",
    title: "Triage issues",
  };

  it("describes a scheduled fresh automation", () => {
    expect(summarizeAutomation(draftToInput(base), { projectName: "Web", hostName: "nuc" })).toBe(
      'Every weekday at 09:00 (America/Denver), create a fresh task "Triage issues" in Web on nuc; skip if previous work is still open; skip missed runs; requires human review',
    );
  });

  it("covers continue, webhook filters, limits and checks", () => {
    const text = summarizeAutomation(
      draftToInput({
        ...base,
        triggerKind: "webhook",
        filters: [{ path: "action", equals: "opened" }],
        mode: "continue",
        groupingKey: "pr-{{payload.number}}",
        overlap: "append",
        continuationEnabled: true,
        continuationObjective: "Finish",
        maxContinuations: "3",
        maxElapsedMinutes: "30",
        checks: "pnpm test\npnpm lint",
        requireHumanReview: false,
      }),
      { projectName: "Web" },
    );
    expect(text).toBe(
      'When a webhook is received where action = "opened", continue the task grouped by "pr-{{payload.number}}" (or create "Triage issues") in Web on the project\'s default host; append to the open task if previous work is still open; continue automatically up to 3 times within 30 minutes; run 2 checks; no human review required',
    );
  });

  it("describes manual watch automations without a missed-run clause", () => {
    const text = summarizeAutomation(
      draftToInput({ ...base, triggerKind: "manual", mode: "watch", overlap: "queue_one" }),
    );
    expect(text).toMatch(/^When run manually, create a watch task "Triage issues"/);
    expect(text).toContain("queue one occurrence");
    expect(text).not.toContain("missed");
  });
});

describe("draft conversion and validation", () => {
  it("round-trips through AutomationInput", () => {
    const draft = {
      ...emptyDraft({ projectId: "p1", timezone: "UTC" }),
      name: "N",
      title: "T",
      criteria: "a\n\n b ",
      checks: "",
      continuationEnabled: true,
      continuationObjective: "Keep going",
      maxContinuations: "4",
      maxElapsedMinutes: "90",
      maxCostUsd: "1.5",
    };
    const { input, errors } = validateDraft(draft);
    expect(errors).toEqual({});
    expect(input?.template.acceptanceCriteria).toEqual(["a", "b"]);
    expect(input?.completion.checks).toBeNull();
    expect(input?.continuation).toEqual({
      enabled: true,
      objective: "Keep going",
      maxContinuations: 4,
      maxElapsedMinutes: 90,
      maxTokens: null,
      maxCostUsd: 1.5,
    });
    const back = draftFromAutomation(input!, { timezone: "UTC" });
    expect(back.criteria).toBe("a\nb");
    expect(back.maxCostUsd).toBe("1.5");
  });

  it("reports inline field errors", () => {
    const { input, errors } = validateDraft({
      ...emptyDraft({ timezone: "UTC" }),
      triggerKind: "cron",
      cronExpr: "0 9 * *",
      mode: "continue",
      continuationEnabled: true,
      maxContinuations: "99",
      filters: [{ path: "", equals: "x" }],
    });
    expect(input).toBeNull();
    expect(errors.name).toBeDefined();
    expect(errors.projectId).toBeDefined();
    expect(errors.title).toBeDefined();
    expect(errors.cronExpr).toMatch(/5 fields/);
    expect(errors.groupingKey).toMatch(/grouping key/);
    expect(errors.continuationObjective).toBeDefined();
    expect(errors.maxContinuations).toMatch(/1 to 50/);
    expect(errors["filters.0.path"]).toBeDefined();
  });

  it("maps zod paths to fields", () => {
    expect(fieldForPath(["continuation", "maxTokens"])).toBe("maxTokens");
    expect(fieldForPath(["filters", 2, "equals"])).toBe("filters.2.equals");
    expect(fieldForPath(["template", "acceptanceCriteria", 0])).toBe("criteria");
    expect(fieldForPath(["nope"])).toBe("form");
  });

  it("converts datetime-local values", () => {
    const iso = localInputToIso("2026-11-02T09:30");
    expect(isoToLocalInput(iso)).toBe("2026-11-02T09:30");
    expect(localInputToIso("")).toBe("");
  });
});

const WORK_FIELDS = [
  "targetKind",
  "targetProjectIds",
  "targetScopeId",
  "sourceKind",
  "sourceIssues",
  "sourceBranches",
  "sourceSince",
  "sourceStatuses",
  "sourceAssigned",
  "sourceLabels",
  "sourceSkipLabels",
  "pollMinutes",
  "recipeKind",
  "deliver",
  "askStages",
  "baseMoved",
  "checksFailed",
  "limitConcurrent",
  "limitStartsPerDay",
  "limitAwaitingReview",
  "limitCostPerDay",
  "activeHours",
  "activeSpans",
  "activeTimezone",
] as const satisfies readonly (keyof AutomationDraft)[];

const pick = (d: AutomationDraft) => Object.fromEntries(WORK_FIELDS.map((k) => [k, d[k]]));

function stored(input: AutomationInput): Automation {
  return {
    ...input,
    id: "a1",
    nextAt: null,
    lastEvaluatedAt: null,
    lastOutcome: null,
    failureCount: 0,
    webhookTokenSet: false,
    createdAt: "2026-11-02T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
  };
}

describe("automation work drafts", () => {
  const base = emptyDraft({ projectId: "p1", timezone: "UTC" });

  it("lists the three presets", () => {
    expect([...PRESETS]).toEqual(["issues-overnight", "issues-now", "chore"]);
  });

  it.each([
    ["issues-overnight", { ...presetDraft("issues-overnight", base) }],
    ["issues-now", { ...presetDraft("issues-now", base) }],
    [
      "chore",
      { ...presetDraft("chore", base), name: "Weekly chore", title: "Tidy", targetScopeId: "s1" },
    ],
    [
      "chore across projects",
      {
        ...presetDraft("chore", base),
        name: "Weekly chore",
        title: "Tidy",
        targetKind: "projects" as const,
        targetProjectIds: ["p1", "p2"],
      },
    ],
  ])("round-trips the %s preset", (_name, preset) => {
    const draft = { ...preset, name: preset.name || "Preset" };
    const { input, errors } = validateDraft(draft);
    expect(errors).toEqual({});
    expect(input).not.toBeNull();
    const parsed = AutomationInput.parse(draftToInput(draft));
    expect(parsed).toEqual(AutomationInput.parse(input));
    const back = draftFromAutomation(stored(parsed), { timezone: "UTC" });
    expect(pick(back)).toEqual(pick(draft));
    expect(draftFromAutomation(parsed, { timezone: "UTC" })).toEqual(back);
  });

  it("applies a preset over the unsaved draft, keeping what the preset does not set", () => {
    const typed = { ...base, name: "My night run", objective: "Fix what is asked", hostId: "h1" };
    const draft = newDraft(base, JSON.stringify(typed), "issues-overnight");
    expect(draft.name).toBe("My night run");
    expect(draft.objective).toBe("Fix what is asked");
    expect(draft.hostId).toBe("h1");
    expect(draft.deliver).toBe("pr");
    expect(draft.activeHours).toBe(true);
    // Nothing typed yet: the preset's name, as before.
    expect(newDraft(base, JSON.stringify(base), "issues-overnight").name).toBe("Overnight issues");
    expect(newDraft(base, null, "issues-now")).toEqual(presetDraft("issues-now", base));
    // Without a preset the stored draft comes back; unreadable storage gives the defaults.
    expect(newDraft(base, JSON.stringify(typed), null)).toEqual(typed);
    expect(newDraft(base, "{", null)).toEqual(base);
  });

  it("sends a draft's limits as numbers and the hours as a window", () => {
    const draft = presetDraft("issues-overnight", { ...base, name: "Night" });
    const input = draftToInput({
      ...draft,
      activeTimezone: "America/Denver",
      limitCostPerDay: "12.5",
    });
    expect(input.limits).toEqual({
      maxConcurrent: 2,
      maxStartsPerDay: 6,
      maxAwaitingReview: 6,
      maxCostUsdPerDay: 12.5,
      activeHours: {
        timezone: "America/Denver",
        spans: [{ start: "23:00", end: "06:00" }],
      },
    });
    expect(input.sources).toEqual([
      {
        kind: "issues",
        statuses: ["Todo"],
        assigned: false,
        labels: [],
        skipLabels: [],
        pollMinutes: 15,
        since: "now",
      },
    ]);
    expect(input.gates).toEqual({});
    expect(input.reactions).toEqual({ baseMoved: "rebase", checksFailed: "fix" });
    expect(input.recipe).toEqual({ kind: "staged", coordinate: false });
    expect(input.deliver).toBe("pr");
    expect(input.template.title).toBe("{{item.title}}");
  });

  it("keeps the days the hours may start on, and says them in the summary", () => {
    const draft = presetDraft("issues-overnight", { ...base, name: "Mornings" });
    const input = draftToInput({
      ...draft,
      activeSpans: [
        { start: "04:00", end: "08:00", days: [4, 2, 3] },
        { start: "17:00", end: "24:00", days: [1] },
      ],
      activeTimezone: "America/Los_Angeles",
    });
    expect(input.limits.activeHours).toEqual({
      timezone: "America/Los_Angeles",
      spans: [
        { days: [2, 3, 4], start: "04:00", end: "08:00" },
        { days: [1], start: "17:00", end: "24:00" },
      ],
    });
    expect(AutomationInput.safeParse(input).success).toBe(true);
    expect(draftFromAutomation(stored(input), { timezone: "UTC" }).activeSpans).toEqual([
      { start: "04:00", end: "08:00", days: [2, 3, 4] },
      { start: "17:00", end: "24:00", days: [1] },
    ]);
    expect(summarizeAutomation(input, { projectName: "uplft" })).toContain(
      "Starts new work only on Tuesday to Thursday 04:00-08:00; on Monday 17:00-24:00 (America/Los_Angeles). Work already started, including plans approved later, continues outside the window.",
    );
    // No day, or every day, is the same as no days at all.
    for (const days of [[], [0, 1, 2, 3, 4, 5, 6]]) {
      const spans = draftToInput({
        ...draft,
        activeSpans: [{ start: "09:00", end: "17:00", days }],
      }).limits.activeHours!.spans;
      expect(spans[0]).not.toHaveProperty("days");
    }
    // Hours stored as one span before spans existed load as one.
    const old = {
      ...stored(input),
      limits: { activeHours: { start: "05:00", end: "08:00", timezone: "UTC", days: [2] } },
    };
    expect(draftFromAutomation(old as never, { timezone: "UTC" }).activeSpans).toEqual([
      { start: "05:00", end: "08:00", days: [2] },
    ]);
    expect(weekdaysText([6, 0])).toBe("Saturday and Sunday");
    expect(weekdaysText([1, 3, 5])).toBe("Monday, Wednesday and Friday");
  });

  it("loads an automation without the work fields with the defaults", () => {
    const legacy: Partial<Automation> = stored(draftToInput({ ...base, name: "Old", title: "T" }));
    for (const key of [
      "target",
      "sources",
      "recipe",
      "deliver",
      "limits",
      "gates",
      "reactions",
    ] as const)
      delete legacy[key];
    const draft = draftFromAutomation(legacy as Automation, { timezone: "UTC" });
    expect(draft.targetKind).toBe("project");
    expect(draft.targetProjectIds).toEqual([]);
    expect(draft.targetScopeId).toBe("");
    expect(draft.sourceKind).toBe("template");
    expect(draft.recipeKind).toBe("prompt");
    expect(draft.deliver).toBe("commit");
    expect(draft.limitConcurrent).toBe("");
    expect(draft.limitStartsPerDay).toBe("");
    expect(draft.limitAwaitingReview).toBe("");
    expect(draft.limitCostPerDay).toBe("");
    expect(draft.activeHours).toBe(false);
    expect(draft.askStages).toEqual([]);
    expect(draft.baseMoved).toBe("off");
    expect(draft.checksFailed).toBe("off");
  });

  it("treats a watched-issues automation as manual, unfiltered, fresh and skipping overlap", () => {
    const draft = {
      ...presetDraft("issues-now", base),
      triggerKind: "cron" as const,
      cronExpr: "0 9 * * *",
      cronTimezone: "UTC",
      filters: [{ path: "action", equals: "opened" }],
      mode: "continue" as const,
      groupingKey: "k",
      overlap: "append" as const,
      requireHumanReview: false,
    };
    const { input, errors } = validateDraft(draft);
    expect(errors).toEqual({});
    expect(input?.trigger).toEqual({ kind: "manual" });
    expect(input?.filters).toEqual([]);
    expect(input?.groupingKey).toBeNull();
    expect(input?.mode).toBe("fresh");
    expect(input?.overlap).toBe("skip");
  });

  describe("validateDraft", () => {
    const valid = { ...base, name: "N", title: "T" };
    const errorsOf = (patch: Partial<AutomationDraft>) => validateDraft({ ...valid, ...patch });

    it("asks for projects when several are meant but none are chosen", () => {
      const r = errorsOf({ targetKind: "projects", targetProjectIds: [] });
      expect(r.input).toBeNull();
      expect(r.errors.targetProjectIds).toBe("Choose at least one project");
      expect(errorsOf({ targetKind: "projects", targetProjectIds: ["p1"] }).errors).toEqual({});
    });

    it("asks for a scope when none is chosen", () => {
      const r = errorsOf({ targetKind: "scope", targetScopeId: "" });
      expect(r.input).toBeNull();
      expect(r.errors.targetScopeId).toBe("Choose a scope");
      expect(errorsOf({ targetKind: "scope", targetScopeId: "s1" }).errors).toEqual({});
    });

    it("does not ask for a project when the target is not one project", () => {
      const r = errorsOf({ projectId: "", targetKind: "scope", targetScopeId: "s1" });
      expect(r.errors.projectId).toBeUndefined();
    });

    it("needs a status, a label or assigned issues for the issues source", () => {
      const message = "Choose what opts an issue in: a status, a label, or issues assigned to you";
      const issues = { sourceKind: "watch" as const, sourceStatuses: " , " };
      expect(errorsOf(issues).errors.sourceStatuses).toBe(message);
      expect(errorsOf(issues).input).toBeNull();
      expect(errorsOf({ ...issues, sourceAssigned: true }).errors).toEqual({});
      expect(errorsOf({ ...issues, sourceLabels: "bug" }).errors).toEqual({});
      expect(errorsOf({ ...issues, sourceStatuses: "Todo, Ready" }).errors).toEqual({});
      // Only pull requests: no issue rule applies.
      expect(errorsOf({ ...issues, sourceIssues: false, sourceBranches: true }).errors).toEqual({});
    });

    it("needs issues, pull requests or both when watching", () => {
      const r = errorsOf({ sourceKind: "watch", sourceIssues: false, sourceBranches: false });
      expect(r.input).toBeNull();
      expect(r.errors.sourceIssues).toBe("Choose issues, your open pull requests, or both");
    });

    it.each(["4", "1441", "", "abc", "7.5"])("rejects a check interval of %j", (pollMinutes) => {
      const r = errorsOf({ sourceKind: "watch", pollMinutes });
      expect(r.input).toBeNull();
      expect(r.errors.pollMinutes).toBe("The check interval must be a whole number from 5 to 1440");
    });

    it.each(["5", "1440"])("accepts a check interval of %s", (pollMinutes) => {
      expect(errorsOf({ sourceKind: "watch", pollMinutes }).errors).toEqual({});
    });

    it("does not check the interval for a template source", () => {
      expect(errorsOf({ pollMinutes: "1" }).errors).toEqual({});
    });

    it("needs different start and end hours", () => {
      const hours = {
        activeHours: true,
        activeSpans: [{ start: "08:00", end: "08:00", days: [] }],
      };
      const r = errorsOf(hours);
      expect(r.input).toBeNull();
      expect(r.errors["activeSpans.0.end"]).toBe("Start and end must differ");
      const at = (end: string) => ({
        activeHours: true,
        activeSpans: [{ start: "08:00", end, days: [] }],
      });
      expect(errorsOf(at("09:00")).errors).toEqual({});
      expect(errorsOf(at("24:00")).errors).toEqual({});
      expect(errorsOf(at("")).errors["activeSpans.0.end"]).toBe("Choose an end time");
      // The second of several spans is the one named.
      const two = errorsOf({
        activeHours: true,
        activeSpans: [
          { start: "08:00", end: "09:00", days: [] },
          { start: "", end: "10:00", days: [] },
        ],
      });
      expect(two.errors["activeSpans.1.start"]).toBe("Choose a start time");
    });

    it("keeps the hours unchecked while they are off", () => {
      expect(
        errorsOf({ activeSpans: [{ start: "08:00", end: "08:00", days: [] }] }).errors,
      ).toEqual({});
    });

    it("checks the optional limits", () => {
      const r = errorsOf({ limitConcurrent: "9", limitStartsPerDay: "0", limitCostPerDay: "-1" });
      expect(r.errors.limitConcurrent).toMatch(/1 to 8/);
      expect(r.errors.limitStartsPerDay).toMatch(/1 to 100/);
      expect(r.errors.limitCostPerDay).toMatch(/positive/);
      expect(errorsOf({ limitAwaitingReview: "51" }).errors.limitAwaitingReview).toMatch(/1 to 50/);
    });

    it("does not ask for a title when each item's issue title is used", () => {
      const staged = { sourceKind: "watch" as const, recipeKind: "staged" as const, title: "" };
      const r = errorsOf(staged);
      expect(r.errors).toEqual({});
      expect(r.input?.template.title).toBe("{{item.title}}");
      expect(errorsOf({ ...staged, recipeKind: "prompt" }).errors.title).toBe(
        "Task title is required",
      );
    });

    it("maps the new zod paths to fields", () => {
      expect(fieldForPath(["sources", 0, "pollMinutes"])).toBe("pollMinutes");
      expect(fieldForPath(["sources", 1, "statuses"])).toBe("sourceStatuses");
      expect(fieldForPath(["sources", 0, "since"])).toBe("sourceSince");
      expect(fieldForPath(["sources"])).toBe("sourceKind");
      expect(fieldForPath(["target", "projectIds"])).toBe("targetProjectIds");
      expect(fieldForPath(["limits", "maxCostUsdPerDay"])).toBe("limitCostPerDay");
      expect(fieldForPath(["limits", "activeHours", "spans", 1, "end"])).toBe("activeSpans.1.end");
      expect(fieldForPath(["limits", "activeHours", "spans", 0, "start"])).toBe(
        "activeSpans.0.start",
      );
      expect(fieldForPath(["limits", "activeHours", "timezone"])).toBe("activeTimezone");
    });
  });
});

describe("watched work drafts", () => {
  const watch = {
    ...emptyDraft({ projectId: "p1", timezone: "UTC" }),
    name: "Watcher",
    title: "{{item.title}}",
    sourceKind: "watch" as const,
  };
  const roundTrip = (draft: AutomationDraft) => {
    const { input, errors } = validateDraft(draft);
    expect(errors).toEqual({});
    const parsed = AutomationInput.parse(input);
    // Saved as a stored automation and read back, as the editor does after a save.
    return { input: parsed, back: draftFromAutomation(stored(parsed), { timezone: "UTC" }) };
  };

  it("round trips coordination only for staged issue watches", () => {
    const draft = { ...watch, recipeKind: "staged" as const, coordinateIssues: true };
    const { input, back } = roundTrip(draft);
    expect(input.recipe).toEqual({ kind: "staged", coordinate: true });
    expect(back.coordinateIssues).toBe(true);
    expect(draftToInput({ ...back, coordinateIssues: false }).recipe).toEqual({
      kind: "staged",
      coordinate: false,
    });
    expect(draftToInput({ ...back, sourceIssues: false, sourceBranches: true }).recipe).toEqual({
      kind: "staged",
    });
    expect(draftToInput({ ...back, recipeKind: "prompt" }).recipe).toEqual({ kind: "prompt" });
    const legacy = { ...input, recipe: { kind: "staged" as const } };
    expect(draftFromAutomation(legacy).coordinateIssues).toBe(false);
    expect(summarizeAutomation(input)).toContain(
      "Groups related issues into one PR before starting separate worktrees.",
    );
  });

  it("keeps an empty list of statuses empty and saves assigned-to-me alone", () => {
    const draft = { ...watch, sourceStatuses: "", sourceAssigned: true };
    const { input, back } = roundTrip(draft);
    expect(input.sources).toEqual([
      {
        kind: "issues",
        statuses: [],
        assigned: true,
        labels: [],
        skipLabels: [],
        pollMinutes: 15,
        since: "now",
      },
    ]);
    expect(back.sourceStatuses).toBe("");
    expect(back.sourceAssigned).toBe(true);
    expect(pick(back)).toEqual(pick(draft));
    // Reading the saved draft again changes nothing.
    expect(draftToInput(back)).toEqual(draftToInput(draft));
  });

  it("starts a new issues source on Todo", () => {
    const draft = emptyDraft({ timezone: "UTC" });
    expect(draft.sourceStatuses).toBe("Todo");
    expect(draft.sourceIssues).toBe(true);
    expect(draft.sourceSince).toBe("now");
  });

  it("takes issues and pull requests together, with one check interval", () => {
    const draft = {
      ...watch,
      sourceBranches: true,
      sourceSince: "all" as const,
      sourceLabels: "bug, api",
      sourceSkipLabels: "wip",
      pollMinutes: "30",
    };
    const { input, back } = roundTrip(draft);
    expect(input.sources).toEqual([
      {
        kind: "issues",
        statuses: ["Todo"],
        assigned: false,
        labels: ["bug", "api"],
        skipLabels: ["wip"],
        pollMinutes: 30,
        since: "all",
      },
      { kind: "branches", pollMinutes: 30, since: "all" },
    ]);
    expect(input.trigger).toEqual({ kind: "manual" });
    expect(pick(back)).toEqual(pick(draft));
  });

  it("takes only pull requests", () => {
    const draft = { ...watch, sourceIssues: false, sourceBranches: true, pollMinutes: "10" };
    const { input, back } = roundTrip(draft);
    expect(input.sources).toEqual([{ kind: "branches", pollMinutes: 10, since: "all" }]);
    expect(back.sourceKind).toBe("watch");
    expect(back.sourceIssues).toBe(false);
    expect(back.sourceBranches).toBe(true);
    expect(back.pollMinutes).toBe("10");
  });

  it("saves a stage to ask before as ask, and leaves the rest out", () => {
    const draft = { ...watch, recipeKind: "staged" as const, askStages: ["implement" as const] };
    const { input, back } = roundTrip(draft);
    expect(input.gates).toEqual({ implement: "ask" });
    expect(back.askStages).toEqual(["implement"]);
  });

  it("drops the stages that no longer apply when the recipe or delivery changes", () => {
    const asked = {
      ...watch,
      recipeKind: "staged" as const,
      deliver: "pr" as const,
      askStages: ["assess", "implement", "deliver", "refresh", "fix"] as const,
    };
    const draft = { ...asked, askStages: [...asked.askStages] };
    expect(draftToInput(draft).gates).toEqual({
      assess: "ask",
      implement: "ask",
      deliver: "ask",
      refresh: "ask",
      fix: "ask",
    });
    expect(draftToInput({ ...draft, recipeKind: "prompt" }).gates).toEqual({
      deliver: "ask",
      refresh: "ask",
      fix: "ask",
    });
    expect(draftToInput({ ...draft, deliver: "commit" }).gates).toEqual({
      assess: "ask",
      implement: "ask",
      refresh: "ask",
      fix: "ask",
    });
    expect(applicableStages("prompt", "commit")).toEqual(["prompt", "refresh", "fix"]);
    expect(applicableStages("staged", "pr")).toEqual([
      "assess",
      "implement",
      "deliver",
      "refresh",
      "fix",
    ]);
  });

  it("sends both reactions, and they follow how far it goes until they are chosen", () => {
    expect(draftToInput(watch).reactions).toEqual({ baseMoved: "off", checksFailed: "off" });
    const publishing = changeDeliver(watch, "pr");
    expect(draftToInput(publishing).reactions).toEqual({
      baseMoved: "rebase",
      checksFailed: "fix",
    });
    expect(changeDeliver(publishing, "commit").baseMoved).toBe("off");
    const chosen = { ...publishing, baseMoved: "off" as const };
    const { input, back } = roundTrip(chosen);
    expect(input.reactions).toEqual({ baseMoved: "off", checksFailed: "fix" });
    expect(back.baseMoved).toBe("off");
    expect(back.checksFailed).toBe("fix");
    // A choice made by hand is kept when the delivery changes.
    expect(changeDeliver(chosen, "push").baseMoved).toBe("off");
  });

  describe("a source made with the API or CLI", () => {
    const made = (sources: unknown[]) =>
      stored(AutomationInput.parse({ ...draftToInput(watch), sources }));
    const resave = (a: Automation, patch: Partial<AutomationDraft> = {}) =>
      draftToInput({ ...draftFromAutomation(a, { timezone: "UTC" }), ...patch }).sources;

    it("keeps a branches source's since", () => {
      const a = made([{ kind: "branches", since: "now", pollMinutes: 30 }]);
      expect(resave(a)).toEqual(a.sources);
      expect(resave(a, { name: "Renamed" })).toEqual(a.sources);
    });

    it("keeps different intervals until the interval is edited", () => {
      const a = made([
        { kind: "issues", statuses: ["Todo"], pollMinutes: 60 },
        { kind: "branches", pollMinutes: 5 },
      ]);
      expect(resave(a)).toEqual(a.sources);
      expect(
        resave(a, { pollMinutes: "20" }).map((s) => "pollMinutes" in s && s.pollMinutes),
      ).toEqual([20, 20]);
    });

    it("keeps a status containing a comma until the statuses are edited", () => {
      const a = made([{ kind: "issues", statuses: ["Ready, reviewed"] }]);
      expect(resave(a)).toEqual(a.sources);
      const edited = resave(a, { sourceStatuses: "Ready, reviewed, Todo" })[0];
      expect(edited?.kind === "issues" && edited.statuses).toEqual(["Ready", "reviewed", "Todo"]);
    });
  });

  it("shows the effective reactions of a stored automation that has none", () => {
    const old = stored(draftToInput(changeDeliver(watch, "pr")));
    const { reactions: _drop, ...rest } = old;
    const draft = draftFromAutomation(rest as Automation, { timezone: "UTC" });
    expect(draft.baseMoved).toBe("rebase");
    expect(draft.checksFailed).toBe("fix");
  });
});

describe("summaries of work", () => {
  const watch = {
    ...emptyDraft({ projectId: "p1", timezone: "UTC" }),
    name: "Watcher",
    title: "{{item.title}}",
    sourceKind: "watch" as const,
  };

  it("describes issues assigned to you, delivered as a pull request, asking before it implements", () => {
    const draft = changeDeliver(
      {
        ...watch,
        sourceStatuses: "",
        sourceAssigned: true,
        recipeKind: "staged" as const,
        askStages: ["implement" as const],
      },
      "pr",
    );
    expect(summarizeAutomation(draftToInput(draft), { projectName: "Web" })).toBe(
      "Watches issues assigned to you, in Web. Each one is assessed, then implemented, then a pull request is opened. Asks you before it implements the plan. When the base moves it rebases; when checks fail the agent fixes them.",
    );
  });

  it("describes statuses, assignment and pull requests across projects", () => {
    const draft = changeDeliver(
      {
        ...watch,
        sourceAssigned: true,
        sourceBranches: true,
        recipeKind: "staged" as const,
        targetKind: "projects" as const,
        targetProjectIds: ["p1", "p2", "p3"],
        askStages: ["implement" as const],
      },
      "pr",
    );
    expect(summarizeAutomation(draftToInput(draft))).toBe(
      "Watches issues with status Todo or assigned to you, and your open pull requests, in 3 projects. Each one is assessed, then implemented, then a pull request is opened. Asks you before it implements the plan. When the base moves it rebases; when checks fail the agent fixes them.",
    );
  });

  it("describes labels, skipped labels, taking everything on and no reactions", () => {
    const draft = {
      ...watch,
      sourceStatuses: "Todo, Ready",
      sourceLabels: "bug",
      sourceSkipLabels: "wip, blocked",
      sourceSince: "all" as const,
      targetKind: "scope" as const,
      targetScopeId: "s1",
    };
    expect(summarizeAutomation(draftToInput(draft), { scopeName: "Work" })).toBe(
      "Watches issues with status Todo or Ready that also have the label bug, skipping those labeled wip or blocked, in the Work scope. Issues that already match are taken on too. Each one is worked on, then the changes are committed locally.",
    );
    expect(
      summarizeAutomation(
        draftToInput({ ...watch, sourceStatuses: "", sourceLabels: "bug, api" }),
        { projectName: "Web" },
      ),
    ).toMatch(/^Watches issues with one of the labels bug or api, in Web\./);
  });

  it("describes only pull requests, asking before several steps and one reaction", () => {
    const draft = {
      ...watch,
      sourceIssues: false,
      sourceBranches: true,
      deliver: "push" as const,
      askStages: ["prompt", "deliver", "fix"] as AutomationDraft["askStages"],
      baseMoved: "off" as const,
      checksFailed: "fix" as const,
    };
    expect(summarizeAutomation(draftToInput(draft), { projectName: "Web" })).toBe(
      "Watches your open pull requests, in Web. Each one is worked on, then the branch is pushed. Asks you before it starts, it publishes and it fixes failing checks. When the base moves it does nothing; when checks fail the agent fixes them.",
    );
  });

  it("keeps the wording of a plain task and names where a chore runs", () => {
    const chore = {
      ...emptyDraft({ projectId: "p1", timezone: "UTC" }),
      name: "Chore",
      title: "Tidy",
    };
    expect(summarizeAutomation(draftToInput(chore), { projectName: "Web" })).toBe(
      'When run manually, create a fresh task "Tidy" in Web on the project\'s default host; skip if previous work is still open; requires human review',
    );
    const scoped = { ...presetDraft("chore", chore), name: "Chore", title: "Tidy" };
    expect(
      summarizeAutomation(draftToInput({ ...scoped, targetScopeId: "s1" }), { scopeName: "Work" }),
    ).toBe(
      'When run manually, create a fresh task "Tidy" in the Work scope on the project\'s default host; skip if previous work is still open; requires human review',
    );
    expect(
      summarizeAutomation(
        draftToInput({ ...scoped, targetKind: "projects", targetProjectIds: ["a", "b"] }),
      ),
    ).toContain('create a fresh task "Tidy" in 2 projects on the');
  });
});

describe("history helpers", () => {
  const occ = (
    id: string,
    createdAt: string,
    state: Occurrence["state"] = "fired",
  ): Occurrence => ({
    id,
    automationId: "a1",
    key: id,
    scheduledFor: null,
    state,
    taskId: null,
    reason: null,
    outcome: null,
    createdAt,
  });

  it("merges, dedupes and sorts newest first", () => {
    const merged = mergeOccurrences(
      [occ("o1", "2026-01-01T00:00:00Z"), occ("o2", "2026-01-02T00:00:00Z")],
      [occ("o2", "2026-01-02T00:00:00Z", "failed"), occ("o3", "2026-01-03T00:00:00Z")],
    );
    expect(merged.map((o) => o.id)).toEqual(["o3", "o2", "o1"]);
    expect(merged[1]!.state).toBe("failed");
  });

  it("normalizes history responses", () => {
    expect(normalizeHistory([occ("a", "x")])).toHaveLength(1);
    expect(normalizeHistory({ items: [occ("a", "x")] })).toHaveLength(1);
    expect(normalizeHistory(null)).toEqual([]);
  });

  it("builds the curl example", () => {
    expect(curlExample("tok", "https://h/api/hooks/a1")).toBe(
      "curl -X POST -H 'Authorization: Bearer tok' -H 'Content-Type: application/json' -d '{}' https://h/api/hooks/a1",
    );
  });
});

describe("Run batch now", () => {
  const watch = {
    ...emptyDraft({ projectId: "p1", timezone: "UTC" }),
    name: "Watcher",
    title: "{{item.title}}",
    sourceKind: "watch" as const,
    recipeKind: "staged" as const,
  };
  const hours = {
    activeHours: true,
    activeSpans: [{ start: "04:00", end: "08:00", days: [3] }],
    activeTimezone: "America/Los_Angeles",
  };

  it("is the Run now of an enabled automation that coordinates the issues it watches", () => {
    const coordinated = stored(draftToInput({ ...watch, coordinateIssues: true }));
    expect(startsBatch(coordinated)).toBe(true);
    expect(startsBatch({ ...coordinated, enabled: false })).toBe(false);
    expect(startsBatch(stored(draftToInput({ ...watch, coordinateIssues: false })))).toBe(false);
    expect(
      startsBatch(stored(draftToInput({ ...watch, coordinateIssues: true, recipeKind: "prompt" }))),
    ).toBe(false);
    expect(startsBatch(stored(draftToInput(emptyDraft({ projectId: "p1" }))))).toBe(false);
    expect(RUN_BATCH_LABEL).toBe("Run batch now");
    expect(RUN_BATCH_HELP).toBe(
      "Starts this queue outside scheduled hours for up to four hours. Limits and approvals still apply.",
    );
  });

  it("says in the summary that it does not change the saved hours, and how plans are answered", () => {
    const text = summarizeAutomation(draftToInput({ ...watch, coordinateIssues: true, ...hours }));
    expect(text).toContain(
      "Starts new work only on Wednesday 04:00-08:00 (America/Los_Angeles). Work already started, including plans approved later, continues outside the window. Run batch now starts what is queued then outside these hours for up to four hours, within the same limits; the hours stay as saved.",
    );
    expect(text).toContain(
      "When a plan needs your answer, you can send guidance from Attention for another assessment; it never approves implementation.",
    );
    const plain = summarizeAutomation(
      draftToInput({ ...watch, coordinateIssues: false, ...hours }),
    );
    expect(plain).not.toContain("Run batch now");
    expect(plain).not.toContain("guidance");
  });

  it("reads the occurrence of the response for its message", () => {
    const occ = (state: Occurrence["state"], reason: string | null = null) => ({
      id: "occ_1",
      state,
      reason,
    });
    expect(
      runNowMessage("Nightly", { occurrence: occ("fired", "Batch start requested"), task: null }),
    ).toEqual({ tone: "success", message: "Nightly: Batch start requested" });
    expect(
      runNowMessage("Nightly", { occurrence: occ("fired", "Checked for work"), task: null }),
    ).toEqual({ tone: "success", message: "Nightly: Checking for work" });
    expect(
      runNowMessage("Nightly", {
        occurrence: occ("fired"),
        task: { id: "tsk_1", title: "Nightly", state: "ready" },
      }),
    ).toEqual({ tone: "success", message: "Nightly started" });
    expect(
      runNowMessage("Nightly", { occurrence: occ("skipped_overlap", "Still open"), task: null }),
    ).toEqual({
      tone: "success",
      message: "Nightly: occurrence recorded (skipped overlap: Still open)",
    });
    expect(
      runNowMessage("Nightly", { occurrence: occ("failed", "Project unavailable"), task: null }),
    ).toEqual({ tone: "error", message: "Nightly could not run: Project unavailable" });
  });
});
