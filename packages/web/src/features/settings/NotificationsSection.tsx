import type { NotificationSettings } from "@pifi/protocol";
import {
  Bell,
  BellOff,
  BellRing,
  CircleSlash,
  type LucideIcon,
  RefreshCw,
  Send,
  Smartphone,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { BACK_STATE } from "../../app/useBackTo";
import type { Tone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field, fieldControlProps } from "../../components/ui/Field";
import { ListRow } from "../../components/ui/List";
import { Select } from "../../components/ui/Select";
import { InlineStatus } from "../../components/ui/StatusChip";
import {
  ErrorState,
  FatalError,
  InlineError,
  LoadingState,
  UnsupportedCapability,
} from "../../components/ui/states";
import { toast } from "../../components/ui/Toast";
import { isObject, useApiResource } from "../../lib/useResource";
import { shell } from "../../native/native";
import {
  dropDeadSubscription,
  type NotificationState,
  needsHomeScreen,
  notificationState,
  type PushStatus,
  refreshPushSubscription,
  sendTestNotification,
  subscribePush,
  unsubscribePush,
} from "../../push";
import { ApiClientError, apiPatch, errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { SectionPage } from "./shared";

const STATES: Record<
  NotificationState,
  { icon: LucideIcon; label: string; tone: Tone; guidance: string }
> = {
  on: {
    icon: BellRing,
    label: "On",
    tone: "success",
    guidance: "This device is subscribed. Send a test to see that notifications reach you.",
  },
  enable: {
    icon: Bell,
    label: "Enable notifications",
    tone: "neutral",
    guidance:
      "Enable notifications to hear about sessions that need input, finished, failed, or are ready for review.",
  },
  reconnect: {
    icon: RefreshCw,
    label: "Reconnect notifications",
    tone: "warning",
    guidance:
      "Notifications are allowed here, but PiFi has no working subscription for this device. Reconnect to register it.",
  },
  blocked: {
    icon: BellOff,
    label: "Blocked in system settings",
    tone: "danger",
    guidance:
      "Allow notifications for this site in your browser's site settings (or the system notification settings for the Home Screen app), then come back.",
  },
  install: {
    icon: Smartphone,
    label: "Install on Home Screen",
    tone: "warning",
    guidance: "On iPhone and iPad, only the Home Screen app can be notified.",
  },
  unsupported: {
    icon: CircleSlash,
    label: "Not supported here",
    tone: "warning",
    guidance: "This browser cannot receive web push here.",
  },
};

const NATIVE_GUIDANCE =
  "The iOS app cannot be notified. Open PiFi in Safari, add it to the Home Screen and enable notifications there.";

/**
 * How this device stands, checked when shown, on return to the foreground and when the
 * connection recovers. Checking re-registers a granted subscription and never asks for anything.
 */
function usePushStatus() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const live = useSyncStore((s) => s.connection.state === "live");
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const run = ++latest.current;
    const next = await refreshPushSubscription();
    if (run === latest.current) setStatus(next);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a recovered connection checks again
  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh, live]);
  const state = status && notificationState(status, needsHomeScreen());
  return { status, state, refresh };
}

/** More › Notifications: one row saying how this device stands. */
export function NotificationEntry() {
  const { state } = usePushStatus();
  return (
    <ListRow
      to="/settings/notifications"
      state={BACK_STATE}
      data-keyboard-item
      leading={<Bell aria-hidden />}
      title="Notifications"
      subtitle={state ? STATES[state].label : "Checking…"}
      chevron
    />
  );
}

/** Accept the settings object directly or wrapped as `{ settings }`. */
function normalizeSettings(v: unknown): NotificationSettings | null {
  const s = isObject(v) && isObject(v.settings) ? v.settings : v;
  if (!isObject(s) || !Number.isInteger(s.awayAfterMinutes)) return null;
  return { awayAfterMinutes: s.awayAfterMinutes as number };
}

/** Settings › Notifications (spec 16). */
export function NotificationsSection() {
  const { status, state, refresh } = usePushStatus();
  const [busy, setBusy] = useState<"enable" | "disable" | "test" | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [accepted, setAccepted] = useState(false);
  const res = useApiResource<unknown>(
    "/api/me/notification-settings",
    (v) => !!normalizeSettings(v),
  );
  const settings = useMemo(() => (res.data ? normalizeSettings(res.data) : null), [res.data]);

  // Must stay synchronous up to subscribePush(): the permission prompt needs the user gesture.
  const enable = () => {
    setBusy("enable");
    setActionError(null);
    subscribePush()
      .then((p) => {
        if (p === "granted") toast.success("Notifications enabled on this device");
        else if (p === "denied") {
          toast.error("Notifications were blocked. Allow them in your browser settings.");
        }
      })
      .catch(setActionError)
      .finally(() => {
        void refresh();
        setBusy(null);
      });
  };

  const disable = async () => {
    setBusy("disable");
    setActionError(null);
    setAccepted(false);
    try {
      await unsubscribePush();
      toast.success("Notifications disabled on this device");
    } catch (e) {
      setActionError(e);
    } finally {
      await refresh();
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setActionError(null);
    setAccepted(false);
    try {
      const r = await sendTestNotification();
      if (r.sent > 0) setAccepted(true);
      else if (r.removed > 0) {
        await dropDeadSubscription();
        await refresh();
        throw new Error("The push service no longer knows this subscription. Reconnect it.");
      } else throw new Error("The push service did not accept the test. Try again shortly.");
    } catch (e) {
      setActionError(e);
      toast.error(`Test notification failed: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const view = state ? STATES[state] : null;
  const native = shell() === "native";

  return (
    <SectionPage
      testId="settings-notifications"
      title="Notifications"
      description="Push notifications for sessions that are waiting on you."
    >
      <Card title="This device">
        {!view || !status ? (
          <LoadingState label="Checking this device…" />
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <InlineStatus icon={view.icon} label={view.label} tone={view.tone} />
              {state === "on" && status.device && (
                <span className="text-muted">Subscribed as {status.device}</span>
              )}
            </div>
            <p className="text-sm text-muted">
              {state === "unsupported" && native ? NATIVE_GUIDANCE : view.guidance}
            </p>
            {settings && (
              <p className="text-sm text-muted">
                Computers are notified straight away. Phones and tablets wait until no computer has
                been used for {minutes(settings.awayAfterMinutes)}.
              </p>
            )}

            {state === "install" && (
              <ol className="list-decimal space-y-1 rounded-md border border-border bg-surface-2 py-3 pr-3 pl-8 text-sm">
                <li>Tap Share</li>
                <li>Add to Home Screen</li>
                <li>Open PiFi from the Home Screen</li>
                <li>Enable notifications here</li>
              </ol>
            )}

            <div className="flex flex-wrap gap-2">
              {(state === "enable" || state === "reconnect") && (
                <Button
                  variant="primary"
                  icon={<BellRing className="size-4" />}
                  busy={busy === "enable"}
                  disabled={busy !== null && busy !== "enable"}
                  onClick={enable}
                >
                  {view.label}
                </Button>
              )}
              {state === "on" && (
                <>
                  <Button
                    icon={<Send className="size-4" />}
                    busy={busy === "test"}
                    disabled={busy !== null && busy !== "test"}
                    onClick={test}
                  >
                    Send test notification
                  </Button>
                  <Button
                    icon={<BellOff className="size-4" />}
                    busy={busy === "disable"}
                    disabled={busy !== null && busy !== "disable"}
                    onClick={disable}
                  >
                    Disable on this device
                  </Button>
                </>
              )}
            </div>
            {accepted && (
              <p role="status" className="text-sm">
                The push service accepted the test. That is not proof it was shown: check that it
                appears on this device.
              </p>
            )}
            <InlineError error={actionError} />
            <p className="text-sm text-muted">
              Delivery and clearing are best effort: browsers and operating systems may delay, group
              or keep notifications even after you answer elsewhere.
            </p>
          </div>
        )}
      </Card>

      <PreferencesCard res={res} settings={settings} />

      <Card title="How delivery works">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted">
            Each session has one notification. It updates in place as the session moves on (a
            question, a failure, a review, a finished turn) and clears once nothing is waiting.
          </p>
          <p className="text-sm text-muted">
            While you are using a computer (this app on a desktop, or any Mac running a PiFi host),
            only computers are notified. Phones and tablets get the notification once no computer
            has been used for the time set above.
          </p>
          <p className="text-sm text-muted">
            Quiet hours and hidden previews come from each device: use Focus or Do Not Disturb, and
            the system's notification preview setting.
          </p>
        </div>
      </Card>
    </SectionPage>
  );
}

function PreferencesCard({
  res,
  settings,
}: {
  res: ReturnType<typeof useApiResource<unknown>>;
  settings: NotificationSettings | null;
}) {
  const notFound = res.error instanceof ApiClientError && res.error.status === 404;

  return (
    <Card title="Delivery" description="Shared by all your devices.">
      {notFound ? (
        <UnsupportedCapability
          capability="Notification settings"
          reason="This coordinator does not expose notification settings yet"
        />
      ) : res.fatal ? (
        <FatalError error={res.error} />
      ) : res.error && !res.loading && !settings ? (
        <ErrorState
          compact
          title="Could not load notification settings"
          error={res.error}
          onRetry={res.reload}
        />
      ) : !settings ? (
        <LoadingState label="Loading notification settings…" />
      ) : (
        <AwayForm settings={settings} onSaved={(s) => res.setData(s)} />
      )}
    </Card>
  );
}

const AWAY_CHOICES = [1, 2, 5, 10, 15, 30];
const minutes = (n: number) => `${n} minute${n === 1 ? "" : "s"}`;

function AwayForm({
  settings,
  onSaved,
}: {
  settings: NotificationSettings;
  onSaved: (s: NotificationSettings) => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const current = settings.awayAfterMinutes;
  const choices = AWAY_CHOICES.includes(current)
    ? AWAY_CHOICES
    : [...AWAY_CHOICES, current].sort((a, b) => a - b);

  const save = async (awayAfterMinutes: number) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiPatch<unknown>("/api/me/notification-settings", { awayAfterMinutes });
      onSaved(normalizeSettings(res) ?? { awayAfterMinutes });
      toast.success(`Phones and tablets now wait ${minutes(awayAfterMinutes)}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Field
        id={`${id}-away`}
        label="Notify phones and tablets after"
        hint="Minutes without activity on any computer (this app on a desktop, or a Mac running a PiFi host)."
      >
        <Select
          id={`${id}-away`}
          value={String(current)}
          disabled={busy}
          onChange={(e) => void save(Number(e.target.value))}
          {...fieldControlProps(`${id}-away`, { hint: true })}
        >
          {choices.map((n) => (
            <option key={n} value={n}>
              {minutes(n)}
            </option>
          ))}
        </Select>
      </Field>
      <InlineError error={error} />
    </div>
  );
}
