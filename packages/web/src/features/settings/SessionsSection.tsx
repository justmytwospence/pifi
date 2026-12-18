import type { SessionLifecycleSettings } from "@pifi/protocol";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field, fieldControlProps } from "../../components/ui/Field";
import { SwitchRow } from "../../components/ui/Switch";
import { ErrorState, FatalError, InlineError, LoadingState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { useApiResource } from "../../lib/useResource";
import { apiPut, errorMessage } from "../../sync/api";
import { ManagedNote } from "../config/ManagedNote";
import { lockedReason, useConfigStatus } from "../config/useConfigStatus";
import { REMOVE_LANDED_DESCRIPTION, SectionPage } from "./shared";

const PATH = "/api/settings/sessions";

/** A whole number of days between 0 and 365, or null. */
export function parseDays(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 0 && n <= 365 ? n : null;
}

/** Whole minutes between 0 and 10080 (a week), or null. */
export function parseMinutes(text: string): number | null {
  if (!/^\d{1,5}$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 0 && n <= 10080 ? n : null;
}

export const SLEEP_HINT =
  "An idle session with no terminal open and no background work is stopped to free its process. It starts again when you send it a message or open it with pifi tui. Sessions that sleep are not archived for that. 0 never sleeps.";

type NumberField = "archiveEndedAfterDays" | "keepUnreadDays" | "sleepIdleAfterMinutes";
const NUMBER_FIELDS: NumberField[] = [
  "archiveEndedAfterDays",
  "keepUnreadDays",
  "sleepIdleAfterMinutes",
];
type Texts = Record<NumberField, string>;

const textsOf = (s: SessionLifecycleSettings): Texts => ({
  archiveEndedAfterDays: String(s.archiveEndedAfterDays),
  keepUnreadDays: String(s.keepUnreadDays),
  sleepIdleAfterMinutes: String(s.sleepIdleAfterMinutes),
});

/**
 * What the number fields show once the saved settings change: a field still showing what it was
 * loaded with takes the new value; one the user edited keeps the edit (a switch that saves must
 * not throw away a number typed but not saved yet).
 */
export function syncedTexts(shown: Texts, loaded: Texts | null, saved: Texts): Texts {
  const out = { ...saved };
  if (loaded) for (const f of NUMBER_FIELDS) if (shown[f] !== loaded[f]) out[f] = shown[f];
  return out;
}

/** Settings › Sessions: when stopped sessions are archived, idle ones sleep and worktrees go. */
export function SessionsSection() {
  const res = useApiResource<SessionLifecycleSettings>(PATH);
  const ids = useId();
  const { status } = useConfigStatus();
  const lock = (f: string) => lockedReason(status, "settings", "sessions", f);
  const settings = res.data;
  const [texts, setTexts] = useState<Texts>({
    archiveEndedAfterDays: "",
    keepUnreadDays: "",
    sleepIdleAfterMinutes: "",
  });
  /** What the fields were last filled with from the saved settings. */
  const loaded = useRef<Texts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!settings) return;
    const saved = textsOf(settings);
    const before = loaded.current;
    loaded.current = saved;
    setTexts((shown) => syncedTexts(shown, before, saved));
  }, [settings]);
  const set = (f: NumberField) => (value: string) => setTexts((t) => ({ ...t, [f]: value }));

  const endedDays = parseDays(texts.archiveEndedAfterDays);
  const unreadDays = parseDays(texts.keepUnreadDays);
  const sleepMinutes = parseMinutes(texts.sleepIdleAfterMinutes);
  const changed = (f: NumberField) => !!settings && texts[f] !== textsOf(settings)[f];
  const save = async (patch: Partial<SessionLifecycleSettings>) => {
    setBusy(true);
    setError(null);
    try {
      res.setData(await apiPut<SessionLifecycleSettings>(PATH, patch));
      toast.success("Saved");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const saveArchiving = (e: FormEvent) => {
    e.preventDefault();
    if (endedDays === null || unreadDays === null) return;
    void save({
      ...(lock("archiveEndedAfterDays") ? {} : { archiveEndedAfterDays: endedDays }),
      ...(lock("keepUnreadDays") ? {} : { keepUnreadDays: unreadDays }),
    });
  };
  const saveSleep = (e: FormEvent) => {
    e.preventDefault();
    if (sleepMinutes === null || lock("sleepIdleAfterMinutes")) return;
    void save({ sleepIdleAfterMinutes: sleepMinutes });
  };
  const managed = (fields: string[]) =>
    fields.some(lock) && (
      <ManagedNote
        reason="Some of these settings are set in pifi.yaml and cannot be changed here."
        kind="settings"
        id="sessions"
      />
    );
  const numberField = (
    f: NumberField,
    o: { label: string; hint: string; max: number; error: string; invalid: boolean },
  ): ReactNode => (
    <Field id={`${ids}-${f}`} label={o.label} hint={o.hint} error={o.invalid ? o.error : undefined}>
      <TextInput
        id={`${ids}-${f}`}
        type="number"
        inputMode="numeric"
        min={0}
        max={o.max}
        step={1}
        value={texts[f]}
        onChange={(e) => set(f)(e.target.value)}
        disabled={!!lock(f)}
        className="max-w-32"
        {...fieldControlProps(`${ids}-${f}`, {
          hint: true,
          error: o.invalid ? "invalid" : undefined,
        })}
      />
    </Field>
  );

  return (
    <SectionPage
      title="Sessions"
      description="A session stays under Current until you close it or its branch lands. Archived sessions are kept and searchable under Archived."
    >
      {res.fatal ? (
        <FatalError error={res.error} />
      ) : res.error && !res.data ? (
        <ErrorState
          compact
          title="Could not load session settings"
          error={res.error}
          onRetry={res.reload}
        />
      ) : !settings ? (
        <LoadingState label="Loading session settings…" />
      ) : (
        <>
          <Card title="Archiving">
            <form className="flex flex-col gap-4" onSubmit={saveArchiving}>
              {managed(["archiveWhenClosed", "archiveEndedAfterDays", "keepUnreadDays"])}
              <SwitchRow
                label="Archive sessions when you quit Pi"
                description="Quitting Pi, or starting a new session in its pane. Closing a tab or pane only detaches. A worktree branch's primary session stays until the branch lands or its worktree is removed."
                checked={settings.archiveWhenClosed}
                busy={busy}
                disabled={!!lock("archiveWhenClosed")}
                onChange={(archiveWhenClosed) => void save({ archiveWhenClosed })}
              />
              {numberField("archiveEndedAfterDays", {
                label: "Archive stopped sessions after (days)",
                hint: "Sessions nobody closed, such as after a restart or a crash. 0 turns this off. A worktree branch's primary session is kept until the branch lands.",
                max: 365,
                error: "Enter a whole number from 0 to 365.",
                invalid: endedDays === null,
              })}
              {numberField("keepUnreadDays", {
                label: "Keep unread sessions up to (days)",
                hint: "A session whose last reply you have not read is kept this long instead.",
                max: 365,
                error: "Enter a whole number from 0 to 365.",
                invalid: unreadDays === null,
              })}
              <div>
                <Button
                  type="submit"
                  variant="primary"
                  busy={busy}
                  disabled={
                    !(changed("archiveEndedAfterDays") || changed("keepUnreadDays")) ||
                    endedDays === null ||
                    unreadDays === null
                  }
                >
                  Save
                </Button>
              </div>
            </form>
          </Card>
          <Card title="Sleep">
            <form className="flex flex-col gap-4" onSubmit={saveSleep}>
              {managed(["sleepIdleAfterMinutes"])}
              {numberField("sleepIdleAfterMinutes", {
                label: "Sleep idle sessions after (minutes)",
                hint: SLEEP_HINT,
                max: 10080,
                error: "Enter a whole number from 0 to 10080.",
                invalid: sleepMinutes === null,
              })}
              <div>
                <Button
                  type="submit"
                  variant="primary"
                  busy={busy}
                  disabled={!changed("sleepIdleAfterMinutes") || sleepMinutes === null}
                >
                  Save
                </Button>
              </div>
            </form>
          </Card>
          <Card title="Worktrees">
            <div className="flex flex-col gap-4">
              {managed(["removeLandedWorktrees"])}
              <SwitchRow
                label="Remove landed worktrees in every project"
                description={REMOVE_LANDED_DESCRIPTION}
                checked={settings.removeLandedWorktrees}
                busy={busy}
                disabled={!!lock("removeLandedWorktrees")}
                onChange={(removeLandedWorktrees) => void save({ removeLandedWorktrees })}
              />
            </div>
          </Card>
          {error && <InlineError error={error} />}
        </>
      )}
    </SectionPage>
  );
}
