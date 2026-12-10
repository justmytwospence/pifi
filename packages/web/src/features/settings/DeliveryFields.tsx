import {
  DELIVERY_CEILING_LABELS,
  DELIVERY_CEILINGS,
  type DeliveryCeiling,
  type ProjectDelivery,
  type ProjectDeliveryPatch,
} from "@pifi/protocol";
import { useId } from "react";
import { Field, fieldControlProps } from "../../components/ui/Field";
import { Select } from "../../components/ui/Select";
import { SwitchRow } from "../../components/ui/Switch";
import { TextArea, TextInput } from "../../components/ui/TextArea";
import { splitLines } from "./shared";

/** A project's delivery profile as edited: text fields hold what the person typed. */
export interface DeliveryDraft {
  ceiling: DeliveryCeiling;
  base: string;
  branchTemplate: string;
  draft: boolean;
  previewUrl: string;
  /** One glob per line. */
  protectedPaths: string;
  /** Hours, as typed. */
  refreshEveryHours: string;
}

/** The hours as a whole number from 1 to 168, or null. */
function refreshHours(text: string): number | null {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 168 ? n : null;
}

export function deliveryDraft(d: ProjectDelivery): DeliveryDraft {
  return {
    ceiling: d.ceiling,
    base: d.base ?? "",
    branchTemplate: d.branchTemplate,
    draft: d.draft,
    previewUrl: d.previewUrl ?? "",
    protectedPaths: d.protectedPaths.join("\n"),
    refreshEveryHours: String(d.refreshEveryHours),
  };
}

export function deliveryFromDraft(d: DeliveryDraft): ProjectDelivery {
  return {
    ceiling: d.ceiling,
    base: d.base.trim() || null,
    branchTemplate: d.branchTemplate.trim(),
    draft: d.draft,
    previewUrl: d.previewUrl.trim() || null,
    protectedPaths: splitLines(d.protectedPaths),
    // Only shown for a project that may publish; a hidden, unusable value falls back to the default.
    refreshEveryHours: refreshHours(d.refreshEveryHours) ?? 6,
  };
}

/**
 * Only the fields edited since `initial`, so a save does not write back values that changed
 * elsewhere (another card, the CLI, another device) while the form was open.
 */
export function deliveryPatch(initial: DeliveryDraft, d: DeliveryDraft): ProjectDeliveryPatch {
  const next = deliveryFromDraft(d);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof DeliveryDraft)[])
    if (d[key] !== initial[key]) patch[key] = next[key];
  return patch as ProjectDeliveryPatch;
}

/** Friendly checks the server also makes; empty when the draft can be saved. */
export function deliveryProblems(d: DeliveryDraft): {
  branchTemplate?: string;
  previewUrl?: string;
  refreshEveryHours?: string;
} {
  const out: { branchTemplate?: string; previewUrl?: string; refreshEveryHours?: string } = {};
  const badHours = refreshHours(d.refreshEveryHours) === null;
  // The field is only shown (and so only checked) when the project may go past a plan.
  if (d.ceiling !== "plan" && badHours)
    out.refreshEveryHours = "Use a whole number of hours from 1 to 168.";
  const t = d.branchTemplate.trim();
  if (!t.includes("{number}") && !t.includes("{slug}"))
    out.branchTemplate = "Use {number} or {slug} in the branch name.";
  const url = d.previewUrl.trim();
  if (url && !url.startsWith("https://") && !url.startsWith("http://"))
    out.previewUrl = "Start the preview URL with https:// or http://.";
  return out;
}

/** The fields of a project's delivery profile: how far unattended work may go and how it lands. */
export function DeliveryFields({
  value,
  onChange,
  disabled,
}: {
  value: DeliveryDraft;
  onChange: (next: DeliveryDraft) => void;
  disabled?: boolean;
}) {
  const ids = useId();
  const set = <K extends keyof DeliveryDraft>(key: K, v: DeliveryDraft[K]) =>
    onChange({ ...value, [key]: v });
  const problems = deliveryProblems(value);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Field id={`${ids}-ceiling`} label="Unattended work may">
        <Select
          id={`${ids}-ceiling`}
          data-testid="delivery-ceiling"
          value={value.ceiling}
          disabled={disabled}
          onChange={(e) => set("ceiling", e.target.value as DeliveryCeiling)}
        >
          {DELIVERY_CEILINGS.map((c) => (
            <option key={c} value={c}>
              {DELIVERY_CEILING_LABELS[c]}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Field id={`${ids}-base`} label="Base branch" optional>
          <TextInput
            id={`${ids}-base`}
            value={value.base}
            disabled={disabled}
            onChange={(e) => set("base", e.target.value)}
            placeholder="The checkout's default"
            className="font-mono"
            autoCapitalize="off"
            spellCheck={false}
          />
        </Field>
        <Field
          id={`${ids}-branch`}
          label="Branch name for issues"
          hint="{number} and {slug} are filled in"
          error={problems.branchTemplate}
        >
          <TextInput
            id={`${ids}-branch`}
            value={value.branchTemplate}
            disabled={disabled}
            onChange={(e) => set("branchTemplate", e.target.value)}
            className="font-mono"
            autoCapitalize="off"
            spellCheck={false}
            {...fieldControlProps(`${ids}-branch`, { hint: true, error: problems.branchTemplate })}
          />
        </Field>
      </div>
      <SwitchRow
        label="Open pull requests as drafts"
        checked={value.draft}
        disabled={disabled}
        onChange={(v) => set("draft", v)}
      />
      <Field
        id={`${ids}-preview`}
        label="Preview URL"
        optional
        hint="{branch} or {slug}; shown with pushed work"
        error={problems.previewUrl}
      >
        <TextInput
          id={`${ids}-preview`}
          type="url"
          inputMode="url"
          value={value.previewUrl}
          disabled={disabled}
          onChange={(e) => set("previewUrl", e.target.value)}
          placeholder="https://{slug}.example.com"
          className="font-mono"
          autoCapitalize="off"
          spellCheck={false}
          {...fieldControlProps(`${ids}-preview`, { hint: true, error: problems.previewUrl })}
        />
      </Field>
      {value.ceiling !== "plan" && (
        <Field
          id={`${ids}-refresh`}
          label="Update from the base at most every (hours)"
          hint="Sooner when a conflict is predicted."
          error={problems.refreshEveryHours}
        >
          <TextInput
            id={`${ids}-refresh`}
            data-testid="delivery-refresh-hours"
            type="number"
            inputMode="numeric"
            min={1}
            max={168}
            step={1}
            value={value.refreshEveryHours}
            disabled={disabled}
            onChange={(e) => set("refreshEveryHours", e.target.value)}
            className="max-w-32"
            {...fieldControlProps(`${ids}-refresh`, {
              hint: true,
              error: problems.refreshEveryHours,
            })}
          />
        </Field>
      )}
      <Field
        id={`${ids}-protected`}
        label="Never publish changes to"
        optional
        hint="One glob per line: * within a folder, ** across folders, a trailing / for a whole folder."
      >
        <TextArea
          id={`${ids}-protected`}
          value={value.protectedPaths}
          minRows={2}
          disabled={disabled}
          onChange={(e) => set("protectedPaths", e.target.value)}
          className="font-mono"
          autoCapitalize="off"
          spellCheck={false}
          {...fieldControlProps(`${ids}-protected`, { hint: true })}
        />
      </Field>
    </div>
  );
}
