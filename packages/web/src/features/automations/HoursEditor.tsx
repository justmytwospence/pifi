import { Plus, X } from "lucide-react";
import { useId } from "react";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { Field } from "../../components/ui/Field";
import { IconButton } from "../../components/ui/IconButton";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { type DraftSpan, defaultSpan, WEEKDAYS } from "./hours";

const MAX_SPANS = 14;

export interface HoursEditorProps {
  spans: DraftSpan[];
  timezone: string;
  onSpans(next: DraftSpan[]): void;
  onTimezone(next: string): void;
  /** The problem with a span's field, by `<index>.start` or `<index>.end`. */
  spanError?(key: string): string | undefined;
  timezoneError?: string | undefined;
  disabled?: boolean;
}

/**
 * Hours for the week: one or more stretches of the day, each on some days (or every day), in one
 * time zone. A stretch across midnight belongs to the day it starts. Edits an automation's
 * allowed hours and a project's publish hours.
 */
export function HoursEditor({
  spans,
  timezone,
  onSpans,
  onTimezone,
  spanError,
  timezoneError,
  disabled,
}: HoursEditorProps) {
  const set = (i: number, patch: Partial<DraftSpan>) =>
    onSpans(spans.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  return (
    <div className="flex flex-col gap-4" data-testid="hours-editor">
      {spans.map((s, i) => (
        <SpanRow
          // The spans have no identity of their own: an index is the key.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={i}
          index={i}
          span={s}
          many={spans.length > 1}
          {...(spanError ? { error: spanError } : {})}
          disabled={!!disabled}
          onChange={(patch) => set(i, patch)}
          onRemove={() => onSpans(spans.filter((_, k) => k !== i))}
        />
      ))}
      {spans.length < MAX_SPANS && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!!disabled}
            icon={<Plus className="size-4" aria-hidden />}
            onClick={() => onSpans([...spans, { ...defaultSpan(), start: "09:00", end: "17:00" }])}
          >
            Add another time
          </Button>
        </div>
      )}
      <Field label="Time zone" error={timezoneError ?? null}>
        {(p) => (
          <TextInput
            {...p}
            value={timezone}
            disabled={!!disabled}
            onChange={(e) => onTimezone(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
          />
        )}
      </Field>
    </div>
  );
}

function SpanRow({
  index,
  span,
  many,
  error,
  disabled,
  onChange,
  onRemove,
}: {
  index: number;
  span: DraftSpan;
  many: boolean;
  error?: (key: string) => string | undefined;
  disabled: boolean;
  onChange(patch: Partial<DraftSpan>): void;
  onRemove(): void;
}) {
  const hint = useId();
  const toMidnight = span.end === "24:00";
  const days = span.days;
  const everyDay = days.length === 0 || days.length === 7;
  return (
    <fieldset
      className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-[1fr_1fr_auto]"
      aria-label={many ? `Time ${index + 1}` : "Time"}
      disabled={disabled}
    >
      <Field label="From" error={error?.(`${index}.start`) ?? null}>
        {(p) => (
          <TextInput
            {...p}
            type="time"
            value={span.start}
            onChange={(e) => onChange({ start: e.target.value })}
          />
        )}
      </Field>
      <Field label="Until" error={error?.(`${index}.end`) ?? null}>
        {(p) => (
          <TextInput
            {...p}
            type="time"
            value={toMidnight ? "00:00" : span.end}
            disabled={toMidnight}
            onChange={(e) => onChange({ end: e.target.value })}
          />
        )}
      </Field>
      <div className="flex items-end gap-2 sm:justify-end">
        <Checkbox
          label="Until midnight"
          checked={toMidnight}
          onChange={(v) => onChange({ end: v ? "24:00" : "06:00" })}
        />
        {many && (
          <IconButton
            label={`Remove time ${index + 1}`}
            icon={<X className="size-4" aria-hidden />}
            size="sm"
            onClick={onRemove}
          />
        )}
      </div>
      <fieldset className="m-0 min-w-0 border-0 p-0 sm:col-span-3" aria-describedby={hint}>
        <legend className="sr-only">Days</legend>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map(([day, short, long]) => {
            const on = days.includes(day);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                aria-label={`${long}${many ? `, time ${index + 1}` : ""}`}
                onClick={() =>
                  onChange({ days: on ? days.filter((x) => x !== day) : [...days, day] })
                }
                className={cn(
                  "tap inline-flex h-8 min-w-11 items-center justify-center rounded-full px-3 text-subhead font-medium transition-colors disabled:opacity-55",
                  on ? "bg-text text-bg" : "bg-surface-2 text-muted hover:text-text",
                )}
              >
                {short}
              </button>
            );
          })}
        </div>
        <p id={hint} className="mt-1.5 text-xs text-muted">
          {everyDay
            ? "Every day. Pick days to use only those."
            : "A time across midnight belongs to the day it starts."}
        </p>
      </fieldset>
    </fieldset>
  );
}
