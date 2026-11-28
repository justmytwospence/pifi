import type { CatalogConnectionStatus, Project } from "@switchyard/protocol";
import { Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../../app/auth";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Field } from "../../components/ui/Field";
import { ConfirmDialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { InlineError, LoadingState } from "../../components/ui/states";
import { TextLink } from "../../components/ui/TextLink";
import { toast } from "../../components/ui/Toast";
import { formatRelative, formatTime } from "../../lib/time";
import { apiGet, apiPost, isApiError } from "../../sync/api";
import { takeCatalogCallback } from "./catalogCallback";
import { SectionPage, settingsPath } from "./shared";

const CONNECTIONS = "/api/catalog/connections";
const PROJECTS = settingsPath("projects");
export const CATALOG_CONNECT_PATH = settingsPath("projects/connect");
const back = { to: PROJECTS, label: "Projects" };

interface CatalogConflict {
  connectionId: string;
  externalId: string;
  fullName: string;
  projectIds: string[];
}
interface CatalogInventory {
  available: boolean;
  connections: CatalogConnectionStatus[];
  conflicts: CatalogConflict[];
}
type AuthBeginResult =
  | { mode: "oauth"; authorizeUrl: string }
  | {
      mode: "device";
      flowId: string;
      userCode: string;
      verificationUri: string;
      expiresAt: string;
      interval: number;
    };
interface DeviceAuthFlow {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  interval: number;
}
type DevicePollResult =
  | { status: "pending"; interval?: number }
  | { status: "complete"; connection: CatalogConnectionStatus };

function providerUrl(url: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed.href;
  } catch {
    // An unavailable or invalid connector action is not a navigation target.
  }
}

export function useCatalogConnections() {
  const [inventory, setInventory] = useState<CatalogInventory | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a manual or scheduled reload restarts this read
  useEffect(() => {
    const load = new AbortController();
    apiGet<CatalogInventory>(CONNECTIONS, undefined, load.signal).then(
      (value) => {
        if (load.signal.aborted) return;
        setInventory(value);
        setError(null);
      },
      (e) => {
        if (load.signal.aborted) return;
        if (isApiError(e) && (e.status === 404 || e.code === "unsupported_capability")) {
          setInventory({ available: false, connections: [], conflicts: [] });
          setError(null);
        } else setError(e);
      },
    );
    return () => load.abort();
  }, [revision]);
  useEffect(() => {
    const timer = window.setInterval(() => setRevision((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return { inventory, error, reload: () => setRevision((n) => n + 1) };
}

const statusCopy: Record<CatalogConnectionStatus["state"], string> = {
  pending: "Waiting for installation or organization approval",
  ready: "Connected",
  stale: "Sync failed. Showing the last known repositories.",
  suspended: "Installation suspended. Check its status on GitHub.",
  removed: "Installation removed on GitHub",
  disconnected: "Disconnected from Switchyard",
};

export function CatalogConnections({
  catalog: { inventory, error, reload },
  projects,
}: {
  catalog: ReturnType<typeof useCatalogConnections>;
  projects: Project[];
}) {
  if (!inventory && !error) return <LoadingState label="Loading repository connections…" />;
  return (
    <Card
      title="Repository connections"
      description="Choose which repositories to share on GitHub. No host needs to be online."
    >
      {error != null && (
        <div className="space-y-2">
          <InlineError error={error} />
          <Button size="sm" onClick={reload}>
            Reload connections
          </Button>
        </div>
      )}
      {inventory && !inventory.available && (
        <p className="text-sm text-muted">
          The repository connector is unavailable. Existing projects show the last known catalog.
        </p>
      )}
      {inventory?.available && inventory.connections.length === 0 && (
        <p className="text-sm text-muted">No GitHub accounts connected.</p>
      )}
      {inventory?.connections.map((connection) => (
        <ConnectionRow
          key={connection.id}
          connection={connection}
          available={inventory.available}
          reload={reload}
        />
      ))}
      {inventory?.conflicts.map((conflict) => (
        <HistoryConflict
          key={JSON.stringify([conflict.connectionId, conflict.externalId])}
          conflict={conflict}
          projects={projects}
          disabled={!inventory.available}
          reload={reload}
        />
      ))}
    </Card>
  );
}

function ConnectionRow({
  connection: c,
  available,
  reload,
}: {
  connection: CatalogConnectionStatus;
  available: boolean;
  reload: () => void;
}) {
  const [busy, setBusy] = useState<"refresh" | "disconnect" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);
  const refreshOnReturn = useRef(false);
  const disconnected = c.state === "disconnected";
  const install =
    !disconnected && (c.state === "pending" || c.state === "removed")
      ? providerUrl(c.installUrl)
      : undefined;
  const manage = !disconnected ? providerUrl(c.manageUrl) : undefined;

  const mutate = async (action: "refresh" | "disconnect") => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      await apiPost(`${CONNECTIONS}/${encodeURIComponent(c.id)}/${action}`);
      if (action === "disconnect") setConfirm(false);
    } catch (e) {
      setError(e);
    } finally {
      reload();
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!available || disconnected) return;
    const onReturn = () => {
      if (document.visibilityState !== "visible" || !refreshOnReturn.current) return;
      refreshOnReturn.current = false;
      void mutate("refresh");
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  });
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="break-words text-sm font-medium">
        {c.account} <span className="font-normal text-muted">· {c.accountType}</span>
      </p>
      <p className="text-sm text-muted" role="status">
        {statusCopy[c.state]}
      </p>
      {c.lastSyncedAt && (
        <p className="text-xs text-muted">
          Last synced{" "}
          <time dateTime={c.lastSyncedAt} title={formatTime(c.lastSyncedAt)}>
            {formatRelative(c.lastSyncedAt)}
          </time>
        </p>
      )}
      {c.lastError && <p className="break-words text-sm text-warning">{c.lastError}</p>}
      {install && (
        <p className="text-xs text-muted">
          Install the app, select repositories on GitHub, then return here and refresh.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {install && (
          <TextLink
            href={install}
            target="_blank"
            rel="noopener noreferrer"
            variant="action"
            onClick={() => {
              refreshOnReturn.current = true;
            }}
          >
            Install on GitHub
          </TextLink>
        )}
        {manage && !install && (
          <TextLink
            href={manage}
            target="_blank"
            rel="noopener noreferrer"
            variant="action"
            onClick={() => {
              refreshOnReturn.current = true;
            }}
          >
            Manage repositories on GitHub
          </TextLink>
        )}
        {available && !disconnected && (
          <>
            <Button
              size="sm"
              icon={<RefreshCw className="size-4" />}
              busy={busy === "refresh"}
              disabled={busy === "disconnect"}
              onClick={() => void mutate("refresh")}
            >
              {c.state === "pending" || install ? "Refresh connection" : "Refresh"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                setError(null);
                setConfirm(true);
              }}
            >
              Disconnect
            </Button>
          </>
        )}
      </div>
      {c.lastError?.startsWith("Reconnect provider") && (
        <TextLink to={CATALOG_CONNECT_PATH} variant="action">
          Reconnect provider
        </TextLink>
      )}
      {!confirm && <InlineError error={error} />}
      <ConfirmDialog
        open={confirm}
        title={`Disconnect ${c.account}?`}
        onClose={() => {
          if (!busy) setConfirm(false);
        }}
        onConfirm={() => mutate("disconnect")}
        confirmLabel="Disconnect"
        busy={busy === "disconnect"}
        error={error}
      >
        <p className="text-sm">
          Repositories shared only by this connection will move to Previous projects. Checkouts and
          session history will remain.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function HistoryConflict({
  conflict,
  projects,
  disabled,
  reload,
}: {
  conflict: CatalogConflict;
  projects: Project[];
  disabled: boolean;
  reload: () => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const choices = conflict.projectIds.filter((projectId) =>
    projects.some((p) => p.id === projectId),
  );
  return (
    <form
      className="space-y-2 border-t border-border pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || disabled || !choices.includes(choice)) return;
        setBusy(true);
        setError(null);
        try {
          await apiPost(
            `${CONNECTIONS}/${encodeURIComponent(conflict.connectionId)}/resolve-history`,
            {
              externalId: conflict.externalId,
              projectId: choice,
            },
          );
          reload();
          toast.success("Existing history selected");
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field
        id={id}
        label="Choose existing history"
        hint={`More than one previous project matches ${conflict.fullName}. Choose which history to keep using for this repository. The others remain available separately.`}
      >
        <Select
          id={id}
          value={choices.includes(choice) ? choice : ""}
          disabled={disabled || busy}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">Choose a previous project</option>
          {choices.map((projectId) => (
            <option key={projectId} value={projectId}>
              {projects.find((p) => p.id === projectId)?.name} · {projectId}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="submit"
          busy={busy}
          disabled={disabled || !choices.includes(choice)}
        >
          Use selected history
        </Button>
        {choices.includes(choice) && (
          <TextLink
            to={settingsPath(`projects/${encodeURIComponent(choice)}`)}
            target="_blank"
            rel="noreferrer"
          >
            View selected project
          </TextLink>
        )}
      </div>
      <InlineError error={error} />
    </form>
  );
}

function PendingInstallCard({
  connection,
  onReady,
}: {
  connection: CatalogConnectionStatus;
  onReady: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const installUrl = providerUrl(connection.installUrl);
  const opened = useRef(false);

  const check = async () => {
    if (checking) return;
    setChecking(true);
    setError(null);
    try {
      const status = await apiPost<CatalogInventory>(
        `${CONNECTIONS}/${encodeURIComponent(connection.id)}/refresh`,
      );
      const updated = status.connections.find((c) => c.id === connection.id);
      if (updated?.state === "ready") {
        toast.success("GitHub repositories synced");
        onReady();
      }
    } catch (err) {
      setError(err);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible" || !opened.current) return;
      void check();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  });

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Signed in as {connection.account}</p>
      <p className="text-sm text-muted">
        Choose which repositories to share on GitHub. Switchyard syncs them automatically when you
        return to this tab.
      </p>
      <InlineError error={error} />
      <div className="flex flex-wrap gap-2">
        {installUrl && (
          <a
            href={installUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonClasses("primary")}
            onClick={() => {
              opened.current = true;
            }}
          >
            <ExternalLink aria-hidden className="size-4" />
            Choose repositories on GitHub
          </a>
        )}
        <Button size="sm" busy={checking} onClick={check}>
          Check now
        </Button>
        <Link className={buttonClasses("secondary")} to={PROJECTS} replace>
          Open Projects
        </Link>
      </div>
    </div>
  );
}

export function CatalogConnect() {
  const navigate = useNavigate();
  const [flow, setFlow] = useState<DeviceAuthFlow | null>(null);
  const [connected, setConnected] = useState<CatalogConnectionStatus | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const startedOnce = useRef(false);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      const started = await apiPost<AuthBeginResult>(`${CONNECTIONS}/begin`, {});
      if (started.mode === "oauth") {
        const authorizeUrl = providerUrl(started.authorizeUrl);
        if (!authorizeUrl) throw new Error("GitHub did not return a valid sign-in URL.");
        setRedirecting(true);
        window.location.assign(authorizeUrl);
        return;
      }
      const verificationUri = providerUrl(started.verificationUri);
      if (!verificationUri) throw new Error("GitHub did not return a valid sign-in URL.");
      setFlow({ ...started, verificationUri });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  // Start immediately when opening Connect GitHub so OAuth redirects in one click.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once on mount
  useEffect(() => {
    if (startedOnce.current) return;
    startedOnce.current = true;
    void start();
  }, []);

  useEffect(() => {
    if (!flow || connected) return;
    let active = true;
    let timer: number | undefined;
    const schedule = (seconds: number) => {
      timer = window.setTimeout(async () => {
        try {
          const res = await apiPost<DevicePollResult>(`${CONNECTIONS}/poll`, {
            flowId: flow.flowId,
          });
          if (!active) return;
          if (res.status === "complete") {
            setFlow(null);
            toast.success(`Connected GitHub as ${res.connection.account}`);
            if (res.connection.state === "ready") {
              navigate(PROJECTS, { replace: true });
            } else {
              setConnected(res.connection);
            }
          } else {
            schedule(res.interval ?? flow.interval);
          }
        } catch (err) {
          if (!active) return;
          setError(err);
          setFlow(null);
        }
      }, Math.max(1, seconds) * 1000);
    };
    schedule(flow.interval);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [flow, connected, navigate]);

  return (
    <SectionPage
      title="Connect GitHub"
      description="Sign in with GitHub once to list repositories across your personal account and organizations."
      back={back}
    >
      <Card>
        {redirecting || (busy && !flow && !error) ? (
          <LoadingState label="Redirecting to GitHub…" />
        ) : connected ? (
          <PendingInstallCard
            connection={connected}
            onReady={() => navigate(PROJECTS, { replace: true })}
          />
        ) : flow ? (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              Enter this code on GitHub to authorize Switchyard. This page updates automatically
              once you approve it.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <code
                data-testid="github-device-code"
                className="rounded-md border border-border bg-surface-2 px-3 py-2 font-mono text-lg font-semibold tracking-widest"
              >
                {flow.userCode}
              </code>
              <Button
                size="sm"
                icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(flow.userCode);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 2000);
                  } catch {
                    toast.error("Could not copy code");
                  }
                }}
              >
                {copied ? "Copied" : "Copy code"}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={flow.verificationUri}
                target="_blank"
                rel="noreferrer"
                className={buttonClasses("primary")}
              >
                <ExternalLink aria-hidden className="size-4" />
                Open GitHub
              </a>
              <Button
                onClick={() => {
                  setFlow(null);
                  setError(null);
                }}
              >
                Cancel
              </Button>
            </div>
            <p className="text-xs text-subtle">Waiting for GitHub approval…</p>
          </div>
        ) : (
          <div className="space-y-3">
            <InlineError error={error} />
            <Button variant="primary" busy={busy} onClick={start}>
              Sign in with GitHub
            </Button>
          </div>
        )}
      </Card>
    </SectionPage>
  );
}

export function CatalogConnectCallback() {
  const navigate = useNavigate();
  const authenticated = useAuth((s) => s.status === "authenticated");
  const completion = useRef<Promise<{ connection: CatalogConnectionStatus }> | null>(null);
  const [connection, setConnection] = useState<CatalogConnectionStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!authenticated) return;
    if (!completion.current) {
      const callback = takeCatalogCallback();
      if (!callback) {
        setFailed(true);
        return;
      }
      completion.current = apiPost<{ connection: CatalogConnectionStatus }>(
        `${CONNECTIONS}/complete`,
        callback,
      );
    }
    let active = true;
    completion.current.then(
      ({ connection: next }) => {
        if (!active) return;
        toast.success(`Connected GitHub as ${next.account}`);
        if (next.state === "ready") {
          navigate(PROJECTS, { replace: true });
        } else {
          setConnection(next);
        }
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [authenticated, navigate]);

  return (
    <SectionPage title="Connect GitHub" back={back}>
      {connection ? (
        <Card>
          <PendingInstallCard
            connection={connection}
            onReady={() => navigate(PROJECTS, { replace: true })}
          />
        </Card>
      ) : failed ? (
        <Card title="Could not complete GitHub sign-in">
          <p className="text-sm text-muted">
            This sign-in expired or was cancelled. Try connecting GitHub again from this device.
          </p>
          <div>
            <Link className={buttonClasses("primary")} to={CATALOG_CONNECT_PATH} replace>
              Try again
            </Link>
          </div>
        </Card>
      ) : (
        <LoadingState label="Connecting GitHub…" />
      )}
    </SectionPage>
  );
}
