import type { NotificationSettings } from "@switchyard/protocol";
import {
  Bell,
  BellOff,
  BellRing,
  CircleSlash,
  type LucideIcon,
  Send,
  Smartphone,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { Tone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field, fieldControlProps } from "../../components/ui/Field";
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
import {
  currentSubscription,
  isIos,
  isStandalone,
  type PushPermission,
  pushPermission,
  sendTestNotification,
  subscribePush,
  unsubscribePush,
} from "../../push";
import { ApiClientError, apiPatch, errorMessage } from "../../sync/api";
import { SectionPage } from "./shared";

const PERMISSION: Record<
  PushPermission,
  { icon: LucideIcon; label: string; tone: Tone; guidance: string }
> = {
  granted: {
    icon: BellRing,
    label: "Allowed",
    tone: "success",
    guidance: "This device can show Switchyard notifications.",
  },
  denied: {
    icon: BellOff,
    label: "Blocked",
    tone: "danger",
    guidance:
      "Notifications are blocked for this site. Allow them in your browser's site settings (or the system notification settings for the Home Screen app), then reload.",
  },
  default: {
    icon: Bell,
    label: "Not requested yet",
    tone: "neutral",
    guidance:
      "Enable notifications to hear about sessions that need input, finished, failed, or are ready for review.",
  },
  unknown: {
    icon: Bell,
    label: "Unknown",
    tone: "neutral",
    guidance: "The browser did not report a permission state. Try enabling notifications.",
  },
  unsupported: {
    icon: CircleSlash,
    label: "Not supported",
    tone: "warning",
    guidance:
      "This browser cannot receive web push here. On iPhone and iPad, add Switchyard to the Home Screen first.",
  },
};

/** Accept the settings object directly or wrapped as `{ settings }`. */
function normalizeSettings(v: unknown): NotificationSettings | null {
  const s = isObject(v) && isObject(v.settings) ? v.settings : v;
  if (!isObject(s) || !Number.isInteger(s.awayAfterMinutes)) return null;
  return { awayAfterMinutes: s.awayAfterMinutes as number };
}

/** Settings › Notifications (spec 16). */
export function NotificationsSection() {
  const [permission, setPermission] = useState<PushPermission>(() => pushPermission());
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<"enable" | "disable" | "test" | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const iosNeedsInstall = isIos() && !isStandalone();

  useEffect(() => {
    let alive = true;
    currentSubscription()
      .then((s) => alive && setSubscribed(s !== null))
      .catch(() => alive && setSubscribed(false));
    const onVisible = () => {
      if (document.visibilityState === "visible") setPermission(pushPermission());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Must stay synchronous up to subscribePush(): the permission prompt needs the user gesture.
  const enable = () => {
    setBusy("enable");
    setActionError(null);
    subscribePush()
      .then((p) => {
        setPermission(p);
        if (p === "granted") {
          setSubscribed(true);
          toast.success("Notifications enabled on this device");
        } else if (p === "denied") {
          toast.error("Notifications were blocked. Allow them in your browser settings.");
        }
      })
      .catch((e) => {
        setActionError(e);
        setPermission(pushPermission());
      })
      .finally(() => setBusy(null));
  };

  const disable = async () => {
    setBusy("disable");
    setActionError(null);
    try {
      await unsubscribePush();
      setSubscribed(false);
      toast.success("Notifications disabled on this device");
    } catch (e) {
      setActionError(e);
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setActionError(null);
    try {
      await sendTestNotification();
      toast.success("Test notification sent. It can take a few seconds to arrive.");
    } catch (e) {
      setActionError(e);
      toast.error(`Test notification failed: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const p = PERMISSION[permission] ?? PERMISSION.unknown;

  return (
    <SectionPage
      testId="settings-notifications"
      title="Notifications"
      description="Push notifications for sessions that are waiting on you."
    >
      <Card title="This device">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">Permission:</span>
            <InlineStatus icon={p.icon} label={p.label} tone={p.tone} />
            {subscribed !== null && permission === "granted" && (
              <span className="text-muted">
                {subscribed ? "Subscribed to push" : "Not subscribed to push"}
              </span>
            )}
          </div>
          <p className="text-sm text-muted">{p.guidance}</p>

          {iosNeedsInstall && (
            <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
              <p className="mb-2 flex items-center gap-2 font-medium">
                <Smartphone aria-hidden className="size-4 shrink-0" />
                On iPhone and iPad, notifications need the Home Screen app
              </p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>Tap Share</li>
                <li>Add to Home Screen</li>
                <li>Open Switchyard from the Home Screen</li>
                <li>Enable notifications here</li>
              </ol>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {permission !== "unsupported" && !(permission === "granted" && subscribed) && (
              <Button
                variant="primary"
                icon={<BellRing className="size-4" />}
                busy={busy === "enable"}
                disabled={busy !== null && busy !== "enable"}
                onClick={enable}
              >
                Enable notifications
              </Button>
            )}
            {subscribed && (
              <Button
                icon={<BellOff className="size-4" />}
                busy={busy === "disable"}
                disabled={busy !== null && busy !== "disable"}
                onClick={disable}
              >
                Disable on this device
              </Button>
            )}
            <Button
              icon={<Send className="size-4" />}
              busy={busy === "test"}
              disabled={busy !== null && busy !== "test"}
              onClick={test}
            >
              Send test notification
            </Button>
          </div>
          {permission === "unsupported" && (
            <p className="text-xs text-muted">
              Enabling is not possible in this browser. A test notification still goes to your other
              subscribed devices.
            </p>
          )}
          <InlineError error={actionError} />
          <p className="text-sm text-muted">
            Delivery and clearing are best effort: browsers and operating systems may delay, group
            or keep notifications even after you answer elsewhere.
          </p>
        </div>
      </Card>

      <PreferencesCard />

      <Card title="How delivery works">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted">
            Each session has one notification. It updates in place as the session moves on (a
            question, a failure, a review, a finished turn) and clears once nothing is waiting.
          </p>
          <p className="text-sm text-muted">
            While you are using a computer (this app on a desktop, or any Mac running a Switchyard
            host), only computers are notified. Phones and tablets get the notification once no
            computer has been used for the time set above.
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

function PreferencesCard() {
  const res = useApiResource<unknown>(
    "/api/me/notification-settings",
    (v) => !!normalizeSettings(v),
  );
  const settings = useMemo(() => (res.data ? normalizeSettings(res.data) : null), [res.data]);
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
        hint="Minutes without activity on any computer (this app on a desktop, or a Mac running a Switchyard host)."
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
