import { DevicePrompt, type Interaction } from "@pifi/protocol";
import { Copy, ExternalLink } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { codeApi } from "../../features/code/api";
import { apiPost, errorMessage, isApiError } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { Button, buttonClasses } from "../ui/Button";
import { copyText } from "../ui/Copy";

const POLL_MS = 2000;

/** Whether the element is on screen: the page in the foreground and the element not hidden. */
function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [foreground, setForeground] = useState(() => document.visibilityState !== "hidden");
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const update = () => setForeground(document.visibilityState !== "hidden");
    const hide = () => setForeground(false);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", update);
    const observer =
      typeof IntersectionObserver === "function" && ref.current
        ? new IntersectionObserver((entries) => {
            const last = entries[entries.length - 1];
            if (last) setShown(last.isIntersecting);
          })
        : null;
    if (ref.current) observer?.observe(ref.current);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", update);
      observer?.disconnect();
    };
  }, [ref]);
  return foreground && shown;
}

/** Why nothing more will be read. */
type Ended = { message: string };

const GONE = "This sign-in request is no longer waiting.";
const EXPIRED = "This code expired. Cancel, then start the sign-in again.";

/**
 * A pending device sign-in: where to go and the code to enter there. The code is read from the
 * host only while this is on screen, held in this component alone and dropped when it leaves the
 * screen. Only the plugin's own polling says the sign-in worked.
 */
export function DevicePromptView({ interaction }: { interaction: Interaction }) {
  return <Prompt key={`${interaction.id}:${interaction.revision}`} interaction={interaction} />;
}

function Prompt({ interaction }: { interaction: Interaction }) {
  const { id, sessionId, revision } = interaction;
  const pending = interaction.state === "pending";
  const readOnly = useSyncStore((s) => {
    const session = s.sessions[sessionId];
    return !!session && (session.readOnly === true || !!session.archivedAt);
  });
  const upsert = useSyncStore((s) => s.upsertInteraction);
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref);
  const [prompt, setPrompt] = useState<DevicePrompt | null>(null);
  const [ended, setEnded] = useState<Ended | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reading = onScreen && pending && !readOnly && ended === null;

  useEffect(() => {
    if (!reading) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const read = async () => {
      try {
        const raw = await codeApi.devicePrompt(sessionId, id, revision, abort.signal);
        if (!live) return;
        const next = DevicePrompt.nullable().safeParse(raw ?? null);
        setPrompt(next.success ? next.data : null);
        setReadError(next.success ? null : "The sign-in details were not usable.");
      } catch (e) {
        if (!live) return;
        if (isApiError(e, "conflict") || isApiError(e, "not_found")) {
          setEnded({ message: GONE });
          return;
        }
        if (isApiError(e, "unsupported_capability") || isApiError(e, "forbidden")) {
          setEnded({ message: e.message });
          return;
        }
        setReadError(errorMessage(e));
      }
      timer = setTimeout(() => void read(), POLL_MS);
    };
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
      abort.abort();
      setPrompt(null);
      setReadError(null);
    };
  }, [reading, sessionId, id, revision]);

  const expiresAt = prompt?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(
      () => setEnded({ message: EXPIRED }),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const cancel = async () => {
    setBusy(true);
    setCancelError(null);
    try {
      const res = await apiPost<{ interaction?: Interaction }>(
        `/api/interactions/${encodeURIComponent(id)}/answer`,
        { revision, response: { kind: "cancel" } },
      );
      if (res?.interaction) upsert(res.interaction);
    } catch (e) {
      const other = isApiError(e, "already_answered")
        ? (e.details as { interaction?: Interaction } | undefined)?.interaction
        : undefined;
      if (other) upsert(other);
      else setCancelError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = reading && ended === null ? prompt : null;
  const provider = shown ? new URL(shown.verificationUri).host : null;
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-3">
      {!pending ? (
        <p role="status" className="text-sm text-muted">
          {GONE}
        </p>
      ) : readOnly ? (
        <p className="text-sm text-muted">This session is read-only.</p>
      ) : ended ? (
        <p role="status" className="text-sm text-muted">
          {ended.message}
        </p>
      ) : shown ? (
        <>
          <p className="text-sm break-words">
            Enter this code at <strong className="break-all">{provider}</strong>
          </p>
          <p
            data-testid="device-code"
            className="rounded-md border border-border bg-surface-2 px-3 py-2 text-center font-mono text-xl break-all select-all"
          >
            {shown.userCode}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon={<Copy aria-hidden className="size-4" />}
              onClick={() => void copyText(shown.userCode, "Code copied")}
            >
              Copy code
            </Button>
            <a
              href={shown.verificationUri}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClasses("secondary", "md", "gap-2")}
            >
              Open sign-in page
              <ExternalLink aria-hidden className="size-4" />
              <span className="sr-only">(external, {provider})</span>
            </a>
          </div>
        </>
      ) : (
        <p role="status" className="text-sm text-muted">
          Waiting for the sign-in code…
        </p>
      )}
      {pending && !readOnly && (
        <>
          {!ended && readError && (
            <p role="alert" className="text-sm text-danger">
              Could not read the sign-in code: {readError}
            </p>
          )}
          {cancelError && (
            <p role="alert" className="text-sm text-danger">
              Could not cancel: {cancelError}
            </p>
          )}
          <Button className="self-start" variant="ghost" busy={busy} onClick={() => void cancel()}>
            Cancel
          </Button>
        </>
      )}
    </div>
  );
}
