import type { Host, ProviderInfo, ProviderSignIn, ProviderSignInStep } from "@pifi/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, buttonClasses } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { CopyButton } from "../../components/ui/Copy";
import { Dialog } from "../../components/ui/Overlay";
import { Spinner } from "../../components/ui/Spinner";
import { TextInput } from "../../components/ui/TextArea";
import { cn } from "../../lib/cn";
import { errorMessage, isApiError } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import {
  answerProviderSignIn,
  cancelProviderSignIn,
  listProviders,
  providerSignInStatus,
  startProviderSignIn,
} from "./providerSignInApi";

const TOO_OLD = (host: string) => `Update PiFi on ${host} to sign in from here.`;

function problem(e: unknown, hostName: string): string {
  return isApiError(e, "unsupported_capability") ? TOO_OLD(hostName) : errorMessage(e);
}

/** One line per provider with its sign-in state and the ways to sign in. */
export function ProviderRows({
  providers,
  onSignIn,
}: {
  providers: ProviderInfo[];
  onSignIn: (p: ProviderInfo, method: "oauth" | "api_key") => void;
}) {
  return (
    <ul className="divide-y divide-border">
      {providers.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="font-medium">{p.name}</span>{" "}
            <span
              className={cn(
                "text-xs",
                p.configured && p.source === "stored" ? "text-success" : "text-muted",
              )}
            >
              {p.configured
                ? p.source === "stored"
                  ? "Signed in"
                  : "Configured"
                : "Not signed in"}
            </span>
          </span>
          {p.oauth && (
            <Button size="sm" onClick={() => onSignIn(p, "oauth")}>
              Sign in
            </Button>
          )}
          {p.apiKey && (
            <Button size="sm" variant="ghost" onClick={() => onSignIn(p, "api_key")}>
              Use an API key
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function useProviders(hostId: string, enabled: boolean) {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` reloads the list
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    setProviders(null);
    setError(null);
    listProviders(hostId, ac.signal).then(
      (p) => !ac.signal.aborted && setProviders(p),
      (e) => !ac.signal.aborted && setError(e),
    );
    return () => ac.abort();
  }, [hostId, enabled, attempt]);
  return { providers, error, reload: () => setAttempt((n) => n + 1) };
}

function StepView({ step }: { step: ProviderSignInStep }) {
  if (step.kind === "auth_url") {
    return (
      <div className="flex flex-col gap-1">
        <a
          href={step.url}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonClasses("primary", "sm"), "self-start")}
        >
          Open the sign-in page
        </a>
        {step.instructions && <p className="text-muted">{step.instructions}</p>}
      </div>
    );
  }
  if (step.kind === "device_code") {
    return (
      <p className="flex flex-wrap items-center gap-2">
        <span>
          Open{" "}
          <a
            href={step.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {step.verificationUri}
          </a>{" "}
          and enter <span className="font-mono font-semibold">{step.userCode}</span>
        </span>
        <CopyButton text={step.userCode} />
      </p>
    );
  }
  if (step.kind === "info") {
    return (
      <div className="text-muted">
        <p>{step.message}</p>
        {step.links.map((l) => (
          <a
            key={l.url}
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block underline"
          >
            {l.label ?? l.url}
          </a>
        ))}
      </div>
    );
  }
  return <p className="text-muted">{step.message}</p>;
}

/** The running sign-in: Pi's links and questions, one after the other. */
export function ProviderFlow({
  hostId,
  hostName,
  providerId,
  method,
  onClose,
}: {
  hostId: string;
  hostName: string;
  providerId: string;
  method: "oauth" | "api_key";
  onClose: () => void;
}) {
  const [flow, setFlow] = useState<ProviderSignIn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [posting, setPosting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const flowRef = useRef<ProviderSignIn | null>(null);
  flowRef.current = flow;
  const postingRef = useRef(false);
  postingRef.current = posting;
  // Status replies sent before the last answer are stale: they must not overwrite its result.
  const generation = useRef(0);
  const hostNameRef = useRef(hostName);
  hostNameRef.current = hostName;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the sign-in
  useEffect(() => {
    let live = true;
    setFlow(null);
    setError(null);
    setValue("");
    startProviderSignIn(hostId, providerId, method).then(
      (f) => {
        if (live) setFlow(f);
        // Closed before the host answered: do not leave the sign-in running there.
        else if (f.state === "starting" || f.state === "waiting")
          void cancelProviderSignIn(hostId, f.flowId).catch(() => {});
      },
      (e) => live && setError(problem(e, hostNameRef.current)),
    );
    return () => {
      live = false;
      const f = flowRef.current;
      if (f && (f.state === "starting" || f.state === "waiting"))
        void cancelProviderSignIn(hostId, f.flowId).catch(() => {});
    };
  }, [hostId, providerId, method, attempt]);

  const flowId = flow?.flowId;
  const active = flow?.state === "waiting" || flow?.state === "starting";
  useEffect(() => {
    if (!flowId || !active) return;
    const t = window.setInterval(() => {
      if (postingRef.current) return;
      const sent = generation.current;
      providerSignInStatus(hostId, flowId).then(
        (f) => !postingRef.current && sent === generation.current && setFlow(f),
        () => {},
      );
    }, 2000);
    return () => window.clearInterval(t);
  }, [hostId, flowId, active]);

  const state = flow?.state;
  useEffect(() => {
    if (state === "cancelled") closeRef.current();
    if (state !== "signed_in") return;
    const t = window.setTimeout(() => closeRef.current(), 3000);
    return () => window.clearTimeout(t);
  }, [state]);

  const answer = async (v: string) => {
    if (!flow?.prompt) return;
    setPosting(true);
    generation.current++;
    try {
      setFlow(await answerProviderSignIn(hostId, flow.flowId, flow.prompt.id, v));
      setValue("");
    } catch (e) {
      // A typed secret is not kept around after a failed answer.
      if (flow.prompt.type === "secret") setValue("");
      setError(problem(e, hostName));
    } finally {
      setPosting(false);
    }
  };
  const cancel = async () => {
    const f = flowRef.current;
    flowRef.current = null;
    if (f) await cancelProviderSignIn(hostId, f.flowId).catch(() => {});
    onClose();
  };
  return (
    <ProviderFlowView
      flow={flow}
      error={error}
      hostName={hostName}
      method={method}
      value={value}
      setValue={setValue}
      posting={posting}
      onAnswer={(v) => void answer(v)}
      onCancel={() => void cancel()}
      onRetry={() => setAttempt((n) => n + 1)}
      onClose={onClose}
    />
  );
}

/** What the sign-in shows for its current state. */
export function ProviderFlowView({
  flow,
  error,
  hostName,
  method,
  value,
  setValue,
  posting,
  onAnswer,
  onCancel,
  onRetry,
  onClose,
}: {
  flow: ProviderSignIn | null;
  error: string | null;
  hostName: string;
  method: "oauth" | "api_key";
  value: string;
  setValue: (v: string) => void;
  posting: boolean;
  onAnswer: (value: string) => void;
  onCancel: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const retry = (
    <span className="flex gap-2">
      <Button size="sm" onClick={() => onRetry()}>
        Try again
      </Button>
      <Button size="sm" variant="ghost" onClick={onClose}>
        Close
      </Button>
    </span>
  );

  if (error !== null) {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p role="alert" className="break-words text-danger">
          {error}
        </p>
        {retry}
      </div>
    );
  }
  if (!flow) {
    return (
      <span className="inline-flex items-center gap-2 text-sm text-muted">
        <Spinner /> Starting sign-in…
      </span>
    );
  }
  if (flow.state === "signed_in") {
    return (
      <p role="status" className="text-sm text-success">
        Signed in to {flow.providerName}. Sessions on {hostName} use it from their next message.
      </p>
    );
  }
  if (flow.state === "failed") {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p role="alert" className="break-words text-danger">
          {flow.message ?? "Sign-in did not finish."}
        </p>
        {retry}
      </div>
    );
  }
  const prompt = flow.prompt;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="font-medium">
        {method === "api_key" ? "API key for" : "Sign in to"} {flow.providerName}
      </p>
      {flow.steps.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps only append
        <StepView key={i} step={s} />
      ))}
      {prompt && (
        <div className="flex flex-col gap-2">
          <p>{prompt.message}</p>
          {prompt.type === "select" ? (
            <div className="flex flex-col gap-1">
              {(prompt.options ?? []).map((o) => (
                <Button key={o.id} size="sm" disabled={posting} onClick={() => onAnswer(o.id)}>
                  {o.label}
                  {o.description && <span className="ml-2 text-muted">{o.description}</span>}
                </Button>
              ))}
            </div>
          ) : (
            <>
              <form
                className="contents"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (value.trim() !== "" && !posting) onAnswer(value.trim());
                }}
              >
                <TextInput
                  aria-label={prompt.message}
                  type={prompt.type === "secret" ? "password" : "text"}
                  autoComplete={prompt.type === "secret" ? "new-password" : "off"}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={prompt.placeholder ?? ""}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </form>
              {prompt.type === "manual_code" && (
                <p className="text-muted">
                  If the browser shows a code or lands on a page that does not load, paste the code
                  or the whole address here.
                </p>
              )}
              <span className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  busy={posting}
                  disabled={value.trim() === ""}
                  onClick={() => onAnswer(value.trim())}
                >
                  Continue
                </Button>
              </span>
            </>
          )}
        </div>
      )}
      {!prompt && flow.steps.length === 0 && (
        <span className="inline-flex items-center gap-2 text-muted">
          <Spinner /> Waiting for Pi…
        </span>
      )}
      <span>
        <Button size="sm" variant="ghost" onClick={() => onCancel()}>
          Cancel
        </Button>
      </span>
    </div>
  );
}

/** Pick a provider (or go straight to one), then sign in. */
export function ProviderSignInDialog({
  hostId,
  hostName,
  providerId,
  open,
  onClose,
}: {
  hostId: string;
  hostName: string;
  providerId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const { providers, error, reload } = useProviders(hostId, open);
  const [chosen, setChosen] = useState<{ id: string; method: "oauth" | "api_key" } | null>(null);
  const known = providers?.find((p) => p.id === providerId) ?? null;
  const close = useCallback(() => {
    setChosen(null);
    onClose();
  }, [onClose]);
  // A named provider goes straight to its sign-in (account sign-in first).
  const target =
    chosen ??
    (known && providerId
      ? { id: known.id, method: known.oauth ? ("oauth" as const) : ("api_key" as const) }
      : null);
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Sign in to a model provider"
      description={`On ${hostName}. Pi saves the sign-in for every session on this host.`}
    >
      {target ? (
        <ProviderFlow
          hostId={hostId}
          hostName={hostName}
          providerId={target.id}
          method={target.method}
          onClose={close}
        />
      ) : error !== null ? (
        <div className="flex flex-col gap-2 text-sm">
          <p role="alert" className="break-words text-danger">
            {problem(error, hostName)}
          </p>
          <span>
            <Button size="sm" onClick={reload}>
              Try again
            </Button>
          </span>
        </div>
      ) : !providers ? (
        <span className="inline-flex items-center gap-2 text-sm text-muted">
          <Spinner /> Loading providers…
        </span>
      ) : (
        <div className="flex flex-col gap-2">
          {providerId && !known && (
            <p role="alert" className="text-sm text-danger">
              Unknown provider "{providerId}"
            </p>
          )}
          <ProviderRows
            providers={providers}
            onSignIn={(p, method) => setChosen({ id: p.id, method })}
          />
        </div>
      )}
    </Dialog>
  );
}

/** The Hosts page card: every provider on the host with its sign-in state. */
export function ModelSignInCard({ host }: { host: Host }) {
  const connected = host.connectivity === "connected";
  const { providers, error, reload } = useProviders(host.id, connected);
  const [chosen, setChosen] = useState<{ id: string; method: "oauth" | "api_key" } | null>(null);
  // Reload the states once a sign-in closes.
  const finish = () => {
    setChosen(null);
    reload();
  };
  return (
    <Card title="Model sign-in" description="The model providers Pi can use on this host.">
      {!connected ? (
        <p className="text-sm text-muted">Connect {host.name} to sign in to providers.</p>
      ) : error !== null ? (
        <p role="alert" className="text-sm text-danger">
          {problem(error, host.name)}
        </p>
      ) : !providers ? (
        <span className="inline-flex items-center gap-2 text-sm text-muted">
          <Spinner /> Loading providers…
        </span>
      ) : (
        <ProviderRows
          providers={providers}
          onSignIn={(p, method) => setChosen({ id: p.id, method })}
        />
      )}
      <Dialog
        open={chosen !== null}
        onClose={finish}
        title="Sign in to a model provider"
        description={`On ${host.name}. Pi saves the sign-in for every session on this host.`}
      >
        {chosen && (
          <ProviderFlow
            hostId={host.id}
            hostName={host.name}
            providerId={chosen.id}
            method={chosen.method}
            onClose={finish}
          />
        )}
      </Dialog>
    </Card>
  );
}

/** Under a session's auth error: a button that opens the sign-in for that provider. */
export function ProviderAuthRecovery({
  sessionId,
  provider,
  readOnly,
}: {
  sessionId: string;
  provider: string;
  readOnly: string | null;
}) {
  const session = useSyncStore((s) => s.sessions[sessionId]);
  const host = useSyncStore((s) => (session ? s.hosts[session.hostId] : undefined));
  const [open, setOpen] = useState(false);
  if (!session || readOnly) return null;
  const hostName = host?.name ?? "this host";
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        Sign in to {provider} on {hostName}
      </Button>
      <ProviderSignInDialog
        hostId={session.hostId}
        hostName={hostName}
        providerId={provider}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
