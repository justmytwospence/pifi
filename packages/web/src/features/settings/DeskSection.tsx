import type { OverseerSettings, OverseerState } from "@pifi/protocol";
import { useEffect, useId, useMemo, useState } from "react";
import { ASK_LABEL } from "../../app/ask";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Checkbox } from "../../components/ui/Checkbox";
import { Field } from "../../components/ui/Field";
import { Select } from "../../components/ui/Select";
import { SwitchRow } from "../../components/ui/Switch";
import { ErrorState, InlineError, LoadingState } from "../../components/ui/states";
import { TextArea, TextInput } from "../../components/ui/TextArea";
import { toast } from "../../components/ui/Toast";
import { errorMessage } from "../../sync/api";
import { useHosts, useSyncStore } from "../../sync/store";
import { ManagedNote } from "../config/ManagedNote";
import { lockedReason, useConfigStatus } from "../config/useConfigStatus";
import { getOverseer, updateOverseerSettings } from "../desk/api";
import { SectionPage } from "./shared";

const MAX_INSTRUCTIONS = 4000;
const ASK_FIELDS = [
  "enabled",
  "hostId",
  "profileId",
  "instructions",
  "digestTime",
  "timezone",
  "needsInputMinutes",
  "wakeOn",
];

/** Settings › Desk: whether the overseer runs, where, and what wakes it. */
export function DeskSection() {
  const ids = useId();
  const { status } = useConfigStatus();
  const lock = (f: string) => lockedReason(status, "settings", "askPifi", f);
  const hosts = useHosts().filter((h) => !h.revokedAt);
  // Select the record, then derive: a fresh array from the selector would re-render forever.
  const profilesById = useSyncStore((s) => s.profiles);
  const profiles = useMemo(() => Object.values(profilesById), [profilesById]);
  const [state, setState] = useState<OverseerState | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [draft, setDraft] = useState<OverseerSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    getOverseer().then((s) => {
      setState(s);
      setDraft(s.settings);
      setLoadError(null);
    }, setLoadError);
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load();
  }, []);

  const save = async (patch: Partial<OverseerSettings>) => {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      const next = await updateOverseerSettings({ ...patch, expectedRevision: state.revision });
      setState(next);
      // Keep what is typed elsewhere on the page: only the saved fields come back from the server.
      setDraft((d) => {
        if (!d) return next.settings;
        const merged = { ...d };
        for (const k of Object.keys(patch) as (keyof OverseerSettings)[]) {
          (merged as Record<string, unknown>)[k] = next.settings[k];
        }
        return merged;
      });
      toast.success("Saved");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const description = `${ASK_LABEL} is one Pi session that oversees all your work: it reads PiFi's state and any session, wakes on events, and acts only through PiFi, asking before it starts or stops anything.`;
  if (loadError && !state) {
    return (
      <SectionPage title={ASK_LABEL} description={description}>
        <ErrorState
          compact
          title="Could not load Ask PiFi settings"
          error={loadError}
          onRetry={load}
        />
      </SectionPage>
    );
  }
  if (!state || !draft) {
    return (
      <SectionPage title={ASK_LABEL} description={description}>
        <LoadingState label="Loading Ask PiFi settings…" />
      </SectionPage>
    );
  }
  const s = state.settings;
  // Until a host is picked, Ask PiFi runs on the coordinator's machine (or the only host).
  const defaultHost = hosts.find((h) => h.id === state.defaultHostId);
  const defaultWhy = defaultHost?.coordinatorMachine
    ? "the coordinator's machine"
    : "the only host";
  const minutesOk = draft.needsInputMinutes >= 5 && draft.needsInputMinutes <= 240;
  const dirty =
    draft.instructions !== s.instructions ||
    draft.digestTime !== s.digestTime ||
    draft.timezone !== s.timezone ||
    draft.needsInputMinutes !== s.needsInputMinutes;
  return (
    <SectionPage title={ASK_LABEL} description={description}>
      {ASK_FIELDS.some(lock) && (
        <ManagedNote
          reason="Some of these settings are set in pifi.yaml and cannot be changed here."
          kind="settings"
          id="askPifi"
        />
      )}
      <Card title="Where it runs">
        <div className="flex flex-col gap-4">
          <SwitchRow
            label={`Turn on ${ASK_LABEL}`}
            description={state.unavailableReason && s.enabled ? state.unavailableReason : undefined}
            checked={s.enabled}
            busy={busy}
            disabled={!!lock("enabled")}
            onChange={(enabled) => void save({ enabled })}
          />
          <Field
            id={`${ids}-host`}
            label="Host"
            hint="Its Pi runs here, in a folder PiFi owns, with no file or shell tools."
          >
            <Select
              id={`${ids}-host`}
              value={s.hostId ?? ""}
              disabled={busy || !!lock("hostId")}
              onChange={(e) => void save({ hostId: e.target.value || null })}
            >
              <option value="">
                {defaultHost ? `${defaultHost.name} (default: ${defaultWhy})` : "Choose a host"}
              </option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                  {h.connectivity === "connected" ? "" : " (offline)"}
                </option>
              ))}
            </Select>
          </Field>
          <Field id={`${ids}-profile`} label="Pi profile" hint="The model and effort it uses.">
            <Select
              id={`${ids}-profile`}
              value={s.profileId ?? ""}
              disabled={busy || !!lock("profileId")}
              onChange={(e) => void save({ profileId: e.target.value || null })}
            >
              <option value="">Default profile</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>
      <Card title="What wakes it">
        <div className="flex flex-col gap-3">
          <Checkbox
            disabled={busy || !!lock("wakeOn")}
            label="A run fails"
            checked={s.wakeOn.failed}
            onChange={(failed) => void save({ wakeOn: { ...s.wakeOn, failed } })}
          />
          <Checkbox
            disabled={busy || !!lock("wakeOn")}
            label="Work is ready for review"
            checked={s.wakeOn.review}
            onChange={(review) => void save({ wakeOn: { ...s.wakeOn, review } })}
          />
          <Checkbox
            disabled={busy || !!lock("wakeOn")}
            label="A question waits on you"
            checked={s.wakeOn.needsInput}
            onChange={(needsInput) => void save({ wakeOn: { ...s.wakeOn, needsInput } })}
          />
          <Field
            id={`${ids}-minutes`}
            label="After waiting (minutes)"
            error={minutesOk ? undefined : "Enter a whole number from 5 to 240."}
          >
            <TextInput
              id={`${ids}-minutes`}
              type="number"
              min={5}
              max={240}
              className="max-w-32"
              value={String(draft.needsInputMinutes)}
              disabled={!!lock("needsInputMinutes")}
              onChange={(e) => setDraft({ ...draft, needsInputMinutes: Number(e.target.value) })}
            />
          </Field>
          <Field
            id={`${ids}-digest`}
            label="Morning digest"
            hint="Local time; leave empty for none."
          >
            <span className="flex gap-2">
              <TextInput
                id={`${ids}-digest`}
                type="time"
                className="max-w-32"
                value={draft.digestTime ?? ""}
                disabled={!!lock("digestTime")}
                onChange={(e) => setDraft({ ...draft, digestTime: e.target.value || null })}
              />
              <TextInput
                aria-label="Time zone"
                className="max-w-56"
                value={draft.timezone}
                disabled={!!lock("timezone")}
                onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}
              />
            </span>
          </Field>
        </div>
      </Card>
      <Card title="Standing instructions">
        <div className="flex flex-col gap-2">
          <TextArea
            aria-label="Standing instructions"
            rows={6}
            maxLength={MAX_INSTRUCTIONS}
            placeholder="Leave homelab alone on weekends. Prefer the NUC for long tasks."
            value={draft.instructions}
            disabled={!!lock("instructions")}
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
          />
          <p className="text-xs text-muted">
            {draft.instructions.length}/{MAX_INSTRUCTIONS}. Included in every briefing.
          </p>
        </div>
      </Card>
      {error && <InlineError error={new Error(error)} />}
      <span>
        <Button
          variant="primary"
          busy={busy}
          disabled={!dirty || !minutesOk}
          onClick={() =>
            void save({
              ...(lock("instructions") ? {} : { instructions: draft.instructions }),
              ...(lock("digestTime") ? {} : { digestTime: draft.digestTime }),
              ...(lock("timezone") ? {} : { timezone: draft.timezone }),
              ...(lock("needsInputMinutes") ? {} : { needsInputMinutes: draft.needsInputMinutes }),
            })
          }
        >
          Save
        </Button>
      </span>
    </SectionPage>
  );
}
