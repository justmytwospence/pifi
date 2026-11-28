import type {
  CatalogAvailableInventory,
  CatalogConnectionStatus,
  CatalogSelection,
  Project,
} from "@switchyard/protocol";
import { Check, Copy, ExternalLink, KeyRound, Plus, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../../app/auth";
import { Badge } from "../../components/ui/Badge";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Checkbox } from "../../components/ui/Checkbox";
import { Field } from "../../components/ui/Field";
import { ConfirmDialog, Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { InlineError, LoadingState } from "../../components/ui/states";
import { TextInput } from "../../components/ui/TextArea";
import { TextLink } from "../../components/ui/TextLink";
import { toast } from "../../components/ui/Toast";
import { formatRelative, formatTime } from "../../lib/time";
import { apiGet, apiPatch, apiPost, isApiError } from "../../sync/api";
import { takeCatalogCallback } from "./catalogCallback";
import { SectionPage, settingsPath } from "./shared";

const CONNECTIONS = "/api/catalog/connections";
const PROJECTS = settingsPath("projects");
export const CATALOG_CONNECT_PATH = settingsPath("projects/connect");
export const CATALOG_CONNECT_PAT_PATH = settingsPath("projects/connect/pat");
export function patTokenUrl(authority = "github.com"): string {
  return `https://${authority}/settings/tokens/new?scopes=repo,read:org,project&description=Switchyard`;
}
export const GITHUB_NEW_PAT_URL = patTokenUrl();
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

export function connectionLabel(c: Pick<CatalogConnectionStatus, "account" | "kind">): string {
  return `${c.account} · ${c.kind === "pat" ? "Personal token" : "GitHub App"}`;
}

const statusCopy: Record<CatalogConnectionStatus["state"], string> = {
  pending: "Waiting for installation or organization approval",
  ready: "Connected",
  stale: "Sync failed. Showing the last known repositories.",
  suspended: "Installation suspended. Check its status on GitHub.",
  removed: "Installation removed on GitHub",
  disconnected: "Disconnected from Switchyard",
};

const statusTone: Record<
  CatalogConnectionStatus["state"],
  "success" | "warning" | "danger" | "neutral"
> = {
  ready: "success",
  pending: "warning",
  stale: "warning",
  suspended: "danger",
  removed: "danger",
  disconnected: "neutral",
};

function selectionSummary(c: CatalogConnectionStatus): string | null {
  if (c.kind !== "pat") return null;
  const owners = c.selection?.owners ?? [];
  const repos = c.selection?.repositories ?? [];
  const parts: string[] = [];
  if (owners.length > 0) parts.push(owners.join(", "));
  if (repos.length > 0) parts.push(`${repos.length} repo${repos.length === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(" · ") : "No repositories selected yet";
}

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
      description="Connect with the GitHub App for personal accounts, or add a Personal Access Token for work organizations."
      actions={
        inventory?.available && (
          <>
            <Link to={CATALOG_CONNECT_PATH} className={buttonClasses("primary", "sm")}>
              <Plus aria-hidden className="size-3.5" />
              Connect GitHub
            </Link>
            <Link to={CATALOG_CONNECT_PAT_PATH} className={buttonClasses("secondary", "sm")}>
              <KeyRound aria-hidden className="size-3.5" />
              Add Personal Token
            </Link>
          </>
        )
      }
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
      {inventory && inventory.connections.length > 0 && (
        <div className="divide-y divide-border">
          {inventory.connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              available={inventory.available}
              reload={reload}
            />
          ))}
        </div>
      )}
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
  const [editRepos, setEditRepos] = useState(false);
  const refreshOnReturn = useRef(false);
  const isPat = c.kind === "pat";
  const disconnected = c.state === "disconnected";
  const install =
    !isPat && !disconnected && (c.state === "pending" || c.state === "removed")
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
  const summary = selectionSummary(c);
  return (
    <div
      data-testid={`catalog-connection-${c.id}`}
      data-account={c.account}
      className="space-y-3 py-4 first:pt-1 last:pb-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className="truncate text-sm font-medium">{c.account}</p>
          <Badge tone="neutral">{isPat ? "Personal token" : "GitHub App"}</Badge>
          <span role="status">
            <Badge tone={statusTone[c.state]}>{statusCopy[c.state]}</Badge>
          </span>
        </div>
        {c.lastSyncedAt && (
          <span className="text-xs text-subtle">
            Synced{" "}
            <time dateTime={c.lastSyncedAt} title={formatTime(c.lastSyncedAt)}>
              {formatRelative(c.lastSyncedAt)}
            </time>
          </span>
        )}
      </div>
      {summary && <p className="truncate text-xs text-muted">{summary}</p>}
      {c.lastError && <p className="break-words text-sm text-warning">{c.lastError}</p>}
      {install && (
        <p className="text-xs text-muted">
          Install the app, select repositories on GitHub, then return here and refresh.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {install && (
          <a
            href={install}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClasses("primary", "sm")}
            onClick={() => {
              refreshOnReturn.current = true;
            }}
          >
            <ExternalLink aria-hidden className="size-3.5" />
            Install on GitHub
          </a>
        )}
        {isPat && available && !disconnected && (
          <Button size="sm" disabled={!!busy} onClick={() => setEditRepos(true)}>
            Edit repositories
          </Button>
        )}
        {manage && !install && (
          <a
            href={manage}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClasses("secondary", "sm")}
            onClick={() => {
              refreshOnReturn.current = true;
            }}
          >
            <ExternalLink aria-hidden className="size-3.5" />
            {isPat ? "Manage token on GitHub" : "Manage repositories on GitHub"}
          </a>
        )}
        {available && !disconnected && (
          <>
            <Button
              size="sm"
              icon={<RefreshCw className="size-3.5" />}
              busy={busy === "refresh"}
              disabled={busy === "disconnect"}
              onClick={() => void mutate("refresh")}
            >
              {c.state === "pending" || install ? "Refresh connection" : "Refresh"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto text-muted hover:text-danger"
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
        <TextLink to={isPat ? CATALOG_CONNECT_PAT_PATH : CATALOG_CONNECT_PATH} variant="action">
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
      {isPat && (
        <Dialog
          open={editRepos}
          onClose={() => setEditRepos(false)}
          title={`Edit repositories · ${c.account}`}
          description="Choose organizations and individual repositories to include in Switchyard."
        >
          <CatalogPatPicker
            connectionId={c.id}
            initialSelection={c.selection}
            onSaved={() => {
              setEditRepos(false);
              reload();
              toast.success("Repositories updated");
            }}
            onCancel={() => setEditRepos(false)}
          />
        </Dialog>
      )}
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

function toggleSetItem(set: Set<string>, value: string, checked: boolean): Set<string> {
  const next = new Set(set);
  if (checked) next.add(value);
  else next.delete(value);
  return next;
}

export function CatalogPatPicker({
  connectionId,
  initialSelection,
  onSaved,
  onCancel,
}: {
  connectionId: string;
  initialSelection?: CatalogSelection | null;
  onSaved: () => void;
  onCancel?: () => void;
}) {
  const [inventory, setInventory] = useState<CatalogAvailableInventory | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [owners, setOwners] = useState<Set<string>>(() => new Set(initialSelection?.owners ?? []));
  const [repositories, setRepositories] = useState<Set<string>>(
    () => new Set(initialSelection?.repositories ?? []),
  );
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(() => setAttempt((n) => n + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt triggers explicit reload
  useEffect(() => {
    const controller = new AbortController();
    setInventory(null);
    setLoadError(null);
    apiGet<CatalogAvailableInventory>(
      `${CONNECTIONS}/${encodeURIComponent(connectionId)}/available`,
      undefined,
      controller.signal,
    ).then(
      (value) => {
        if (!controller.signal.aborted) setInventory(value);
      },
      (err) => {
        if (!controller.signal.aborted) setLoadError(err);
      },
    );
    return () => controller.abort();
  }, [connectionId, attempt]);

  const trimmed = query.trim().toLowerCase();
  const filteredOwners = useMemo(() => {
    if (!inventory) return [];
    if (!trimmed) return inventory.owners;
    return inventory.owners.filter(
      (o) =>
        o.login.toLowerCase().includes(trimmed) ||
        inventory.repositories.some(
          (r) =>
            r.owner.toLowerCase() === o.login.toLowerCase() &&
            `${r.owner}/${r.name}`.toLowerCase().includes(trimmed),
        ),
    );
  }, [inventory, trimmed]);

  const filteredRepos = useMemo(() => {
    if (!inventory) return [];
    const sorted = [...inventory.repositories].sort((a, b) =>
      `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`),
    );
    if (!trimmed) return sorted;
    return sorted.filter((r) => `${r.owner}/${r.name}`.toLowerCase().includes(trimmed));
  }, [inventory, trimmed]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await apiPatch(`${CONNECTIONS}/${encodeURIComponent(connectionId)}/selection`, {
        selection: {
          owners: [...owners],
          repositories: [...repositories],
        },
      });
      onSaved();
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  if (!inventory && !loadError) {
    return <LoadingState label="Loading accessible organizations and repositories…" />;
  }
  if (loadError) {
    return (
      <div className="space-y-3">
        <InlineError error={loadError} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={load}>
            Retry
          </Button>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (!inventory) return null;

  const shownRepos = filteredRepos.slice(0, 200);
  return (
    <div className="space-y-4">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle"
        />
        <TextInput
          type="search"
          aria-label="Search organizations or repositories"
          placeholder="Search organizations or repositories"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="pl-8"
        />
      </div>
      <p className="text-xs text-muted">
        {owners.size} organization{owners.size === 1 ? "" : "s"} and {repositories.size} individual
        repositor{repositories.size === 1 ? "y" : "ies"} selected.
      </p>
      {filteredOwners.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Organizations & accounts</legend>
          <p className="text-xs text-muted">Checking an account includes all repositories in it.</p>
          <div className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface-2/40">
            {filteredOwners.map((o) => (
              <div key={o.login} className="px-3 py-2">
                <Checkbox
                  label={
                    <span>
                      {o.login} <span className="text-xs text-muted">({o.type})</span>
                    </span>
                  }
                  checked={owners.has(o.login)}
                  onChange={(checked) => setOwners((prev) => toggleSetItem(prev, o.login, checked))}
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Repositories</legend>
        {shownRepos.length === 0 ? (
          <p className="text-sm text-muted">
            {inventory.repositories.length === 0
              ? "No accessible repositories returned by this token."
              : "No repositories match your search."}
          </p>
        ) : (
          <div className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface-2/40">
            {shownRepos.map((r) => {
              const fullName = `${r.owner}/${r.name}`;
              const viaOwner = owners.has(r.owner);
              return (
                <div key={r.externalId} className="px-3 py-2">
                  <Checkbox
                    label={
                      <span>
                        {fullName}
                        {viaOwner && (
                          <span className="ml-1.5 text-xs text-muted">(via {r.owner})</span>
                        )}
                      </span>
                    }
                    checked={repositories.has(fullName)}
                    onChange={(checked) =>
                      setRepositories((prev) => toggleSetItem(prev, fullName, checked))
                    }
                  />
                </div>
              );
            })}
            {filteredRepos.length > shownRepos.length && (
              <p className="px-3 py-2 text-xs text-muted">
                Showing first {shownRepos.length} of {filteredRepos.length} matches. Search to
                narrow the list.
              </p>
            )}
          </div>
        )}
      </fieldset>
      <InlineError error={saveError} />
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        {onCancel && (
          <Button disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button variant="primary" busy={saving} onClick={() => void save()}>
          Save selection
        </Button>
      </div>
    </div>
  );
}

export function CatalogConnectPat() {
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [connection, setConnection] = useState<CatalogConnectionStatus | null>(null);

  const submitToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = token.trim();
    if (trimmed.length < 10) {
      setError(new Error("Paste a valid GitHub Personal Access Token."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ connection: CatalogConnectionStatus }>(`${CONNECTIONS}/pat`, {
        token: trimmed,
      });
      setToken("");
      toast.success(`Connected GitHub as ${res.connection.account}`);
      setConnection(res.connection);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionPage
      title={
        connection
          ? `Choose repositories · ${connection.account}`
          : "Connect with Personal Access Token"
      }
      description={
        connection
          ? "Choose which organizations and individual repositories to include in Switchyard."
          : "Use a Classic or Fine-Grained Personal Access Token to access work organizations without installing an app."
      }
      back={back}
    >
      <Card>
        {connection ? (
          <CatalogPatPicker
            connectionId={connection.id}
            initialSelection={connection.selection}
            onSaved={() => {
              toast.success("Repositories updated");
              navigate(PROJECTS, { replace: true });
            }}
            onCancel={() => navigate(PROJECTS, { replace: true })}
          />
        ) : (
          <form className="max-w-xl space-y-5" onSubmit={(e) => void submitToken(e)}>
            <div className="space-y-2.5 rounded-lg border border-border bg-surface-2/50 p-3.5">
              <p className="text-sm text-muted">
                Classic PATs need <code className="text-xs">repo</code>,{" "}
                <code className="text-xs">read:org</code>, and{" "}
                <code className="text-xs">project</code> scopes. Fine-Grained PATs are also
                supported.
              </p>
              <div>
                <a
                  href={GITHUB_NEW_PAT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClasses("secondary", "sm")}
                >
                  <ExternalLink aria-hidden className="size-3.5" />
                  Create a Classic PAT on GitHub
                </a>
              </div>
            </div>
            <Field
              label="Personal access token"
              hint="Your token is stored only on the coordinator."
            >
              {(p) => (
                <TextInput
                  {...p}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="ghp_… or github_pat_…"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              )}
            </Field>
            <InlineError error={error} />
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="submit" variant="primary" busy={busy} disabled={!token.trim()}>
                Continue
              </Button>
              <Link className={buttonClasses("secondary")} to={PROJECTS}>
                Cancel
              </Link>
            </div>
          </form>
        )}
      </Card>
    </SectionPage>
  );
}
