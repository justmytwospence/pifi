import type { SessionLifecycleSettings } from "@pifi/protocol";
import { type FormEvent, useEffect, useId, useState } from "react";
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
import { SectionPage } from "./shared";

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

/** Settings › Sessions: when idle sessions sleep and stopped sessions are archived. */
export function SessionsSection() {
  const res = useApiResource<SessionLifecycleSettings>(PATH);
  const ids = useId();
  const { status } = useConfigStatus();
  const lock = (f: string) => lockedReason(status, "settings", "sessions", f);
  const settings = res.data;
  const [ended, setEnded] = useState("");
  const [unread, setUnread] = useState("");
  const [sleep, setSleep] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!settings) return;
    setEnded(String(settings.archiveEndedAfterDays));
    setUnread(String(settings.keepUnreadDays));
    setSleep(String(settings.sleepIdleAfterMinutes));
  }, [settings]);

  const endedDays = parseDays(ended);
  const unreadDays = parseDays(unread);
  const sleepMinutes = parseMinutes(sleep);
  const dirty =
    !!settings &&
    (ended !== String(settings.archiveEndedAfterDays) ||
      unread !== String(settings.keepUnreadDays) ||
      sleep !== String(settings.sleepIdleAfterMinutes));
  const invalid = endedDays === null || unreadDays === null || sleepMinutes === null;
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
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (endedDays === null || unreadDays === null || sleepMinutes === null) return;
    void save({
      ...(lock("archiveEndedAfterDays") ? {} : { archiveEndedAfterDays: endedDays }),
      ...(lock("keepUnreadDays") ? {} : { keepUnreadDays: unreadDays }),
      ...(lock("sleepIdleAfterMinutes") ? {} : { sleepIdleAfterMinutes: sleepMinutes }),
    });
  };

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
        <Card title="Archiving">
          <form className="flex flex-col gap-4" onSubmit={submit}>
            {[
              "archiveWhenClosed",
              "removeLandedWorktrees",
              "archiveEndedAfterDays",
              "keepUnreadDays",
              "sleepIdleAfterMinutes",
            ].some(lock) && (
              <ManagedNote
                reason="Some of these settings are set in pifi.yaml and cannot be changed here."
                kind="settings"
                id="sessions"
              />
            )}
            <SwitchRow
              label="Archive sessions when you quit Pi"
              description="Quitting Pi, or starting a new session in its pane. Closing a tab or pane only detaches. A worktree branch's primary session stays until the branch lands or its worktree is removed."
              checked={settings.archiveWhenClosed}
              busy={busy}
              disabled={!!lock("archiveWhenClosed")}
              onChange={(archiveWhenClosed) => void save({ archiveWhenClosed })}
            />
            <SwitchRow
              label="Remove landed worktrees in every project"
              description="Projects can also opt in one by one."
              checked={settings.removeLandedWorktrees}
              busy={busy}
              disabled={!!lock("removeLandedWorktrees")}
              onChange={(removeLandedWorktrees) => void save({ removeLandedWorktrees })}
            />
            <Field
              id={`${ids}-ended`}
              label="Archive stopped sessions after (days)"
              hint="Sessions nobody closed, such as after a restart or a crash. 0 turns this off. A worktree branch's primary session is kept until the branch lands."
              error={endedDays === null ? "Enter a whole number from 0 to 365." : undefined}
            >
              <TextInput
                id={`${ids}-ended`}
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                step={1}
                value={ended}
                onChange={(e) => setEnded(e.target.value)}
                disabled={!!lock("archiveEndedAfterDays")}
                className="max-w-32"
                {...fieldControlProps(`${ids}-ended`, {
                  hint: true,
                  error: endedDays === null ? "invalid" : undefined,
                })}
              />
            </Field>
            <Field
              id={`${ids}-unread`}
              label="Keep unread sessions up to (days)"
              hint="A session whose last reply you have not read is kept this long instead."
              error={unreadDays === null ? "Enter a whole number from 0 to 365." : undefined}
            >
              <TextInput
                id={`${ids}-unread`}
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                step={1}
                value={unread}
                onChange={(e) => setUnread(e.target.value)}
                disabled={!!lock("keepUnreadDays")}
                className="max-w-32"
                {...fieldControlProps(`${ids}-unread`, {
                  hint: true,
                  error: unreadDays === null ? "invalid" : undefined,
                })}
              />
            </Field>
            <Field
              id={`${ids}-sleep`}
              label="Sleep idle sessions after (minutes)"
              hint="A session with no terminal or web terminal open and no background work is stopped; it wakes when you open or prompt it. 0 never sleeps."
              error={sleepMinutes === null ? "Enter a whole number from 0 to 10080." : undefined}
            >
              <TextInput
                id={`${ids}-sleep`}
                type="number"
                inputMode="numeric"
                min={0}
                max={10080}
                step={1}
                value={sleep}
                onChange={(e) => setSleep(e.target.value)}
                disabled={!!lock("sleepIdleAfterMinutes")}
                className="max-w-32"
                {...fieldControlProps(`${ids}-sleep`, {
                  hint: true,
                  error: sleepMinutes === null ? "invalid" : undefined,
                })}
              />
            </Field>
            {error && <InlineError error={error} />}
            <div>
              <Button type="submit" variant="primary" busy={busy} disabled={!dirty || invalid}>
                Save
              </Button>
            </div>
          </form>
        </Card>
      )}
    </SectionPage>
  );
}
