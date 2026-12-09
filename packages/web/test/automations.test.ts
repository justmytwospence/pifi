import { type Automation, AutomationInput, type Occurrence } from "@pifi/protocol";
import { describe, expect, it } from "vitest";
import {
  type AutomationDraft,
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
  normalizeHistory,
  PRESETS,
  presetDraft,
  summarizeAutomation,
  validateCron,
  validateDraft,
  validateTimezone,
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
  "sourceStatuses",
  "sourceAssigned",
  "sourceLabels",
  "sourceSkipLabels",
  "pollMinutes",
  "recipeKind",
  "deliver",
  "limitConcurrent",
  "limitStartsPerDay",
  "limitAwaitingReview",
  "limitCostPerDay",
  "activeHours",
  "activeStart",
  "activeEnd",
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
      activeHours: { start: "23:00", end: "06:00", timezone: "America/Denver" },
    });
    expect(input.source).toEqual({
      kind: "issues",
      statuses: ["Todo"],
      assigned: false,
      labels: [],
      skipLabels: [],
      pollMinutes: 15,
    });
    expect(input.recipe).toEqual({ kind: "staged" });
    expect(input.deliver).toBe("pr");
    expect(input.template.title).toBe("{{item.title}}");
  });

  it("loads an automation without the work fields with the defaults", () => {
    const legacy: Partial<Automation> = stored(draftToInput({ ...base, name: "Old", title: "T" }));
    for (const key of ["target", "source", "recipe", "deliver", "limits"] as const)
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

    it("needs a status or assigned issues for the issues source", () => {
      const message = "Choose a status that opts an issue in, or issues assigned to you";
      const issues = { sourceKind: "issues" as const, sourceStatuses: " , " };
      expect(errorsOf(issues).errors.sourceStatuses).toBe(message);
      expect(errorsOf({ ...issues, sourceAssigned: true }).errors).toEqual({});
      expect(errorsOf({ ...issues, sourceStatuses: "Todo, Ready" }).errors).toEqual({});
    });

    it.each(["4", "1441", "", "abc", "7.5"])("rejects a check interval of %j", (pollMinutes) => {
      const r = errorsOf({ sourceKind: "issues", pollMinutes });
      expect(r.input).toBeNull();
      expect(r.errors.pollMinutes).toBe("The check interval must be a whole number from 5 to 1440");
    });

    it.each(["5", "1440"])("accepts a check interval of %s", (pollMinutes) => {
      expect(errorsOf({ sourceKind: "issues", pollMinutes }).errors).toEqual({});
    });

    it("does not check the interval for a template source", () => {
      expect(errorsOf({ pollMinutes: "1" }).errors).toEqual({});
    });

    it("needs different start and end hours", () => {
      const hours = { activeHours: true, activeStart: "08:00", activeEnd: "08:00" };
      const r = errorsOf(hours);
      expect(r.input).toBeNull();
      expect(r.errors.activeEnd).toBe("Start and end must differ");
      expect(errorsOf({ ...hours, activeEnd: "09:00" }).errors).toEqual({});
      expect(errorsOf({ ...hours, activeEnd: "" }).errors.activeEnd).toBe("Choose an end time");
    });

    it("keeps the hours unchecked while they are off", () => {
      expect(errorsOf({ activeStart: "08:00", activeEnd: "08:00" }).errors).toEqual({});
    });

    it("checks the optional limits", () => {
      const r = errorsOf({ limitConcurrent: "9", limitStartsPerDay: "0", limitCostPerDay: "-1" });
      expect(r.errors.limitConcurrent).toMatch(/1 to 8/);
      expect(r.errors.limitStartsPerDay).toMatch(/1 to 100/);
      expect(r.errors.limitCostPerDay).toMatch(/positive/);
      expect(errorsOf({ limitAwaitingReview: "51" }).errors.limitAwaitingReview).toMatch(/1 to 50/);
    });

    it("does not ask for a title when each item's issue title is used", () => {
      const staged = { sourceKind: "issues" as const, recipeKind: "staged" as const, title: "" };
      const r = errorsOf(staged);
      expect(r.errors).toEqual({});
      expect(r.input?.template.title).toBe("{{item.title}}");
      expect(errorsOf({ ...staged, recipeKind: "prompt" }).errors.title).toBe(
        "Task title is required",
      );
    });

    it("maps the new zod paths to fields", () => {
      expect(fieldForPath(["source", "pollMinutes"])).toBe("pollMinutes");
      expect(fieldForPath(["source", "statuses"])).toBe("sourceStatuses");
      expect(fieldForPath(["target", "projectIds"])).toBe("targetProjectIds");
      expect(fieldForPath(["limits", "maxCostUsdPerDay"])).toBe("limitCostPerDay");
      expect(fieldForPath(["limits", "activeHours", "end"])).toBe("activeEnd");
    });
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
