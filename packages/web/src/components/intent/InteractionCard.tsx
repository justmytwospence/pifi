import type { Interaction, InteractionResponse, UINode } from "@pifi/protocol";
import { ArrowUp, ChevronUp } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { create } from "zustand";
import { useBreakpoint } from "../../app/useBreakpoint";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/time";
import { apiPost, errorMessage, isApiError } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu } from "../ui/Menu";
import { Sheet } from "../ui/Overlay";
import { StatusChip } from "../ui/StatusChip";
import { ErrorState } from "../ui/states";
import { TextLink } from "../ui/TextLink";
import { DevicePromptView } from "./DevicePromptView";
import { type FormDraft, FormDraftContext } from "./FormRenderer";
import { headingSlug, Markdown } from "./Markdown";
import { UINodeRenderer } from "./UINodeRenderer";
import { isUnsupported, unsupportedCopy } from "./unsupported";

export interface InteractionCardProps {
  interaction: Interaction;
  /** Read-only session or host offline: show the question without answer controls. */
  readOnlyReason?: string | null;
  className?: string;
  /** Called after the coordinator acknowledged an answer. */
  onAnswered?: (interaction: Interaction) => void;
  /** DOM id (deep links scroll to it). */
  id?: string;
  /** `card` (default) is the whole question; `dock` sits in the request dock. */
  mode?: "card" | "dock";
  /** dock mode: number keys may answer a question (off where several questions share a page). */
  keys?: boolean;
  /** dock mode: fold a long question to three lines, and long option descriptions to two. */
  dense?: boolean;
  /** dock mode: the card has the whole reader, so a plan and its questions share the height. */
  reader?: boolean;
  /** Stick the document header to the top of its scroller (false when the page scrolls). */
  sticky?: boolean;
  /** The page itself scrolls (no padded scroller): pin the header and bar flush. */
  flush?: boolean;
}

const LONG_TITLE = 160;

/** An answer being filled in, while its reader stays mounted. */
export interface InteractionDraft {
  form?: FormDraft;
}

/**
 * Unsent answers by `<interaction id>:<revision>`, held by a reader (the request dock, Attention)
 * so switching between requests keeps what was entered. Memory only: sign-out, a confirmed
 * resolution or a new revision drop them.
 */
export const InteractionDraftsContext = createContext<Map<string, InteractionDraft> | null>(null);

/** Provides a reader's unsent answers; they go with it. */
export function InteractionDrafts({ children }: { children: ReactNode }) {
  const [drafts] = useState(() => new Map<string, InteractionDraft>());
  return (
    <InteractionDraftsContext.Provider value={drafts}>{children}</InteractionDraftsContext.Provider>
  );
}

export const draftKeyOf = (i: Pick<Interaction, "id" | "revision">) => `${i.id}:${i.revision}`;

/** Keep `draft` for `key`, dropping the same request's other revisions; clear when empty. */
export function keepDraft(
  drafts: Map<string, InteractionDraft>,
  key: string,
  draft: InteractionDraft | null,
): void {
  const id = key.slice(0, key.lastIndexOf(":"));
  for (const k of [...drafts.keys()]) if (k !== key && k.startsWith(`${id}:`)) drafts.delete(k);
  if (!draft?.form) drafts.delete(key);
  else drafts.set(key, draft);
}

/** Answers in flight, by draft key: a remounted card stays locked until the host replies. */
const useSending = create<{ keys: Record<string, boolean> }>(() => ({ keys: {} }));
const setSending = (key: string, on: boolean) =>
  useSending.setState((s) => ({ keys: { ...s.keys, [key]: on } }));
/** Requests this device is answering or has answered: the next one may take their place. */
export const answeredHere = new Set<string>();
/** Requests another answer reached first while this device was sending one. */
export const lostHere = new Set<string>();

function hasInteractive(node: UINode): boolean {
  switch (node.t) {
    case "form":
    case "confirm":
    case "actions":
      return true;
    case "list":
      return node.items.some(hasInteractive);
    case "section":
      return node.children.some(hasInteractive);
    case "tabs":
      return node.tabs.some((t) => t.children.some(hasInteractive));
    default:
      return false;
  }
}

export function byLabel(by: string): string {
  if (by === "host") return "the host";
  if (by === "terminal") return "the terminal";
  if (by === "pi") return "Pi";
  return "a device";
}

/**
 * A runtime interaction (extension dialog). Posts the answer with the
 * interaction revision and waits for the acknowledgement; there is no
 * optimistic resolution. A 409 shows "Already answered: <summary>". A dialog with no structured
 * form is only reported: it is answered in the terminal, never from here.
 */
export function InteractionCard({
  interaction: fromProps,
  readOnlyReason,
  className,
  onAnswered,
  id,
  sticky,
  flush,
  mode = "card",
  keys = true,
  dense,
  reader = false,
}: InteractionCardProps) {
  const upsert = useSyncStore((s) => s.upsertInteraction);
  const [error, setError] = useState<unknown>(null);
  const [alreadyAnswered, setAlreadyAnswered] = useState<string | null>(null);
  const [lastResponse, setLastResponse] = useState<InteractionResponse | null>(null);
  // The acknowledged interaction from the answer/409 response, until the prop catches up.
  const [acked, setAcked] = useState<Interaction | null>(null);
  const interaction =
    acked && acked.id === fromProps.id && acked.revision > fromProps.revision ? acked : fromProps;

  const pending = interaction.state === "pending";
  const unsupported = isUnsupported(interaction);
  const devicePrompt =
    (interaction as Interaction & { devicePrompt?: boolean }).devicePrompt === true;
  const [titleOpen, setTitleOpen] = useState(false);
  const drafts = useContext(InteractionDraftsContext);
  const draftKey = draftKeyOf(fromProps);
  const busy = useSending((s) => s.keys[draftKey] === true);
  const formDraft = useMemo(
    () =>
      drafts
        ? {
            initial: drafts.get(draftKey)?.form,
            save: (form: FormDraft) => keepDraft(drafts, draftKey, { form }),
          }
        : null,
    [drafts, draftKey],
  );
  // The unsent answer leaves once the request is confirmed closed.
  useEffect(() => {
    if (!pending) drafts?.delete(draftKey);
  }, [drafts, draftKey, pending]);

  const respond = async (response: InteractionResponse): Promise<void> => {
    if (useSending.getState().keys[draftKey]) return;
    setSending(draftKey, true);
    answeredHere.add(interaction.id);
    lostHere.delete(interaction.id);
    setError(null);
    setLastResponse(response);
    try {
      const res = await apiPost<{ status: string; interaction: Interaction }>(
        `/api/interactions/${encodeURIComponent(interaction.id)}/answer`,
        { revision: interaction.revision, response },
      );
      drafts?.delete(draftKey);
      if (res?.interaction) {
        upsert(res.interaction);
        setAcked(res.interaction);
        onAnswered?.(res.interaction);
      }
    } catch (e) {
      // A transient failure keeps the request, its draft and its place.
      answeredHere.delete(interaction.id);
      if (isApiError(e, "already_answered")) {
        lostHere.add(interaction.id);
        const other = (e.details as { interaction?: Interaction } | undefined)?.interaction;
        if (other) {
          upsert(other);
          setAcked(other);
        }
        setAlreadyAnswered(other?.resolution?.summary ?? "answered on another device");
      } else {
        setError(e);
      }
    } finally {
      setSending(draftKey, false);
    }
  };

  const failure =
    error !== null ? (
      <ErrorState
        compact
        title="Answer not delivered"
        error={errorMessage(error)}
        onRetry={lastResponse ? () => void respond(lastResponse) : undefined}
      />
    ) : null;

  const bp = useBreakpoint();
  if (
    pending &&
    !alreadyAnswered &&
    !unsupported &&
    isDocumentPresentation(interaction.presentation)
  ) {
    return (
      <DocumentInteraction
        id={id}
        interaction={interaction}
        node={interaction.presentation}
        onRespond={(r) => void respond(r)}
        busy={busy}
        disabled={!!readOnlyReason}
        disabledReason={readOnlyReason ?? null}
        failure={failure}
        mobile={bp === "mobile"}
        sticky={sticky ?? true}
        flush={flush ?? false}
        className={className}
      />
    );
  }

  const dock = mode === "dock";
  const split = dock && !devicePrompt ? splitFormPresentation(interaction.presentation) : null;
  const answering = pending && !alreadyAnswered && !unsupported && !devicePrompt;
  // The form shows these between its question and its buttons, always in view.
  const inForm = answering && split !== null;
  const sending = busy ? (
    <p role="status" className="shrink-0 text-sm text-muted">
      Sending answer… waiting for the host to confirm.
    </p>
  ) : null;
  const respondWith = (node: UINode, feedback?: ReactNode) => (
    <FormDraftContext.Provider value={formDraft}>
      <UINodeRenderer
        key={draftKey}
        className={split ? "min-h-0" : undefined}
        node={node}
        onRespond={(r) => void respond(r)}
        busy={busy}
        disabled={!!readOnlyReason}
        dock={
          dock
            ? {
                // Below a document the question needs its own label: the title is far above it.
                title: split?.body ? "" : interaction.title,
                keys: keys && interaction.kind === "question",
                dense: dense === true,
                fitForm: split !== null,
                feedback,
              }
            : undefined
        }
      />
    </FormDraftContext.Provider>
  );
  const clampTitle = dock && dense === true && interaction.title.length > LONG_TITLE;
  return (
    <article
      id={id}
      aria-label={`Question: ${interaction.title}`}
      className={cn(
        "flex min-w-0 flex-col",
        dock ? "gap-2" : "gap-3 py-1",
        inForm && "min-h-0",
        inForm && reader && "mx-auto w-full max-w-[72ch] flex-1",
        className,
      )}
    >
      {dock ? (
        <>
          <h3
            className={cn(
              "shrink-0 text-sm font-semibold break-words phone:text-headline",
              clampTitle && !titleOpen && "line-clamp-3",
              // The last question repeats it, and a phone on its side has no line to spare.
              inForm && reader && split?.body && "short:sr-only",
            )}
          >
            {interaction.title}
          </h3>
          {clampTitle && (
            <TextLink
              size="xs"
              className="shrink-0 self-start"
              onClick={() => setTitleOpen((v) => !v)}
            >
              {titleOpen ? "Show less" : "Show more"}
            </TextLink>
          )}
        </>
      ) : (
        <header className="flex min-w-0 flex-wrap items-start gap-2">
          <h3 className="min-w-0 flex-1 text-sm font-semibold break-words">{interaction.title}</h3>
          <StatusChip kind="interaction" value={interaction.state} size="sm" />
        </header>
      )}

      {alreadyAnswered && (
        <p role="status" className="rounded-md bg-surface-2 px-3 py-2 text-sm">
          Already answered: {alreadyAnswered}
        </p>
      )}

      {unsupported ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted">{unsupportedCopy(interaction)}</p>
          {interaction.resolution && (
            <p className="text-sm text-muted">
              Closed by {byLabel(interaction.resolution.by)}{" "}
              {formatRelative(interaction.resolution.at)}:{" "}
              <span className="text-text">{interaction.resolution.summary}</span>
            </p>
          )}
        </div>
      ) : pending && !alreadyAnswered ? (
        <>
          {readOnlyReason && <p className="shrink-0 text-sm text-muted">{readOnlyReason}</p>}
          {devicePrompt ? (
            // The sign-in view is the whole answer surface, its Cancel included.
            !readOnlyReason && <DevicePromptView interaction={interaction} />
          ) : split ? (
            <FormWithBody
              body={split.body}
              reader={reader}
              what={interaction.kind === "plan" ? "plan" : "details"}
              form={respondWith(
                split.form,
                <>
                  {sending}
                  {failure}
                </>,
              )}
            />
          ) : (
            <>
              {respondWith(interaction.presentation)}
              {!readOnlyReason && !hasInteractive(interaction.presentation) && (
                <div>
                  <Button busy={busy} onClick={() => void respond({ kind: "cancel" })}>
                    Dismiss
                  </Button>
                </div>
              )}
            </>
          )}
          {!inForm && sending}
        </>
      ) : alreadyAnswered ? null : interaction.resolution ? (
        <p className="text-sm text-muted">
          {interaction.state === "resolved" ? "Answered" : "Closed"} by{" "}
          {byLabel(interaction.resolution.by)} {formatRelative(interaction.resolution.at)}:{" "}
          <span className="text-text">{interaction.resolution.summary}</span>
        </p>
      ) : (
        <p className="text-sm text-muted">
          {interaction.state === "expired"
            ? "This question expired before it was answered (Pi closed the dialog)."
            : "This question was canceled."}
        </p>
      )}

      {!inForm && failure}
    </article>
  );
}

/** Each of the two needs this much height to be readable beside the other. */
const SHARE_PX = 160;

/**
 * What a request is about above the form that answers it, each scrolling on its own. In the
 * reader they share the height, the form taking what it needs up to 60%; where there is no room
 * for both, one shows at a time and the other keeps its place.
 */
function FormWithBody({
  body,
  form,
  reader,
  what,
}: {
  body: UINode | null;
  form: ReactNode;
  reader: boolean;
  what: "plan" | "details";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const bodyTop = useRef(0);
  const [cramped, setCramped] = useState(false);
  const [view, setView] = useState<"body" | "form">("body");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !reader || !body || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (el.clientHeight > 0) setCramped(el.clientHeight < SHARE_PX * 2);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [reader, body]);
  const hideBody = cramped && view === "form";
  const hideForm = cramped && view === "body";
  useLayoutEffect(() => {
    if (!hideBody && bodyRef.current) bodyRef.current.scrollTop = bodyTop.current;
  }, [hideBody]);
  return (
    <div
      ref={ref}
      className={cn("relative flex min-h-0 min-w-0 flex-col gap-2", reader && "flex-1")}
    >
      {body && (
        <section
          ref={bodyRef}
          data-testid="request-body"
          // A long document is scrolled by keyboard too.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container
          tabIndex={0}
          aria-label={what === "plan" ? "Plan" : "Details"}
          onScroll={(e) => {
            if (e.currentTarget.clientHeight > 0) bodyTop.current = e.currentTarget.scrollTop;
          }}
          className={cn(
            "relative min-w-0 overflow-y-auto overscroll-contain",
            reader ? "min-h-0 flex-1" : "max-h-[20dvh] shrink-0",
            hideBody && "hidden",
          )}
        >
          <UINodeRenderer node={body} />
        </section>
      )}
      {cramped && (
        <Button
          size="sm"
          variant={view === "body" ? "primary" : "secondary"}
          // Over the form it shares the row of question numbers.
          className={hideBody ? "absolute top-0 right-0 z-10" : "shrink-0 self-start"}
          onClick={() => setView((v) => (v === "body" ? "form" : "body"))}
        >
          {view === "body" ? "Show answers" : `Show ${what}`}
        </Button>
      )}
      <div
        className={cn(
          "min-h-0 min-w-0 flex-col",
          hideForm ? "hidden" : "flex",
          reader && (body && !cramped ? "max-h-[min(60%,calc(100%-160px))] shrink-0" : "flex-1"),
          body && !cramped && "border-t border-border pt-2",
        )}
      >
        {form}
      </div>
    </div>
  );
}

/**
 * A request that ends in a form (a plan with its questions): what comes before the form, title
 * included, and the form itself. Null when something before it answers too.
 */
export function splitFormPresentation(
  node: UINode,
): { body: UINode | null; form: Extract<UINode, { t: "form" }> } | null {
  if (node.t === "form") return { body: null, form: node };
  if (node.t !== "section") return null;
  const last = node.children[node.children.length - 1];
  if (last?.t !== "form") return null;
  const rest = node.children.slice(0, -1);
  if (rest.some(hasInteractive)) return null;
  return { body: rest.length > 0 || node.title ? { ...node, children: rest } : null, form: last };
}

/** A content section that ends in a row of actions (a plan with its options), if `node` is one. */
export function splitPresentation(node: UINode): { body: UINode; actions: UINode } | null {
  if (node.t !== "section" || node.children.length < 2) return null;
  const last = node.children[node.children.length - 1];
  if (last?.t !== "actions") return null;
  const rest = node.children.slice(0, -1);
  if (rest.some(hasInteractive)) return null;
  return { body: { ...node, children: rest }, actions: last };
}

function scrollTo(el: HTMLElement | null, block: "start" | "center") {
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block });
}

/** True while `el` is (at least partly) on screen; assumed visible without IntersectionObserver. */
function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return visible;
}

function firstMarkdown(node: UINode): string | null {
  if (node.t === "markdown") return node.text;
  if (node.t === "section") {
    for (const c of node.children) {
      const m = firstMarkdown(c);
      if (m !== null) return m;
    }
  }
  return null;
}

/** A long document with trailing options (a plan awaiting approval). */
export function isDocumentPresentation(node: UINode): boolean {
  if (!splitPresentation(node)) return false;
  const md = firstMarkdown(node);
  return md !== null && (md.length >= 400 || md.split("\n").length >= 12);
}

/** The first heading of a document, its text and the markdown without it. */
export function leadingHeading(md: string): { title: string | null; rest: string } {
  const m = /^\s*#{1,6}\s+(.+?)\s*(?:\n+|$)/.exec(md);
  return m?.[1] ? { title: m[1], rest: md.slice(m[0].length) } : { title: null, rest: md };
}

/** `##` headings of a document, for the outline. */
export function documentSections(md: string): { text: string; id: string }[] {
  const out: { text: string; id: string }[] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    const m = !fence ? /^##\s+(.+?)\s*$/.exec(line) : null;
    if (m?.[1]) out.push({ text: m[1], id: headingSlug(m[1]) });
  }
  return out;
}

/** Id of the outline entry whose heading is the last one scrolled past the top. */
function useActiveSection(ids: string[], root: React.RefObject<HTMLElement | null>) {
  const [active, setActive] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const key = ids.join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `ids`
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !ids.length) return;
    const els = ids
      .map((i) => root.current?.querySelector<HTMLElement>(`#${CSS.escape(i)}`))
      .filter((e): e is HTMLElement => !!e);
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id);
      },
      { rootMargin: "-56px 0px -70% 0px" },
    );
    for (const e of els) io.observe(e);
    // A click on an entry near the end cannot scroll it to the top: it stays selected until the
    // reader scrolls again.
    const release = () => setPinned(null);
    window.addEventListener("wheel", release, { passive: true });
    window.addEventListener("touchmove", release, { passive: true });
    window.addEventListener("keydown", release);
    return () => {
      io.disconnect();
      window.removeEventListener("wheel", release);
      window.removeEventListener("touchmove", release);
      window.removeEventListener("keydown", release);
    };
  }, [key, root]);
  const shown = pinned ?? active;
  // Mark the heading in the text that the outline highlights.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `ids`
  useEffect(() => {
    const r = root.current;
    if (!r) return;
    for (const h of r.querySelectorAll<HTMLElement>("h2[data-active]")) delete h.dataset.active;
    if (shown) {
      const el = r.querySelector<HTMLElement>(`#${CSS.escape(shown)}`);
      if (el) el.dataset.active = "true";
    }
  }, [shown, key, root]);
  return [shown, setPinned] as const;
}

/**
 * Document question (a plan awaiting approval): no card of its own. The plan's own heading titles
 * it, the question labels the answers, revisions come first. Phone: compact header, prose, a bar
 * with the answers pinned to the bottom. Desktop: a section outline beside prose at a readable
 * measure, and a wrapping bar of answers. The bar hides while the inline options are on screen.
 */
function DocumentInteraction({
  id,
  interaction,
  node,
  onRespond,
  busy,
  disabled,
  disabledReason,
  failure,
  mobile,
  sticky,
  flush,
  className,
}: {
  id?: string;
  interaction: Interaction;
  node: UINode;
  onRespond: (r: InteractionResponse) => void;
  busy: boolean;
  disabled: boolean;
  disabledReason: string | null;
  failure: ReactNode;
  mobile: boolean;
  sticky: boolean;
  flush: boolean;
  className?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLElement>(null);
  const optionsVisible = useOnScreen(optionsRef);
  const [sheet, setSheet] = useState(false);
  const split = splitPresentation(node);
  const md =
    split?.body.t === "section"
      ? (split.body.children.find((c) => c.t === "markdown") as
          | Extract<UINode, { t: "markdown" }>
          | undefined)
      : undefined;
  const { title: heading, rest } = leadingHeading(md?.text ?? "");
  const sections = documentSections(rest);
  const [active, pinSection] = useActiveSection(
    sections.map((s) => s.id),
    bodyRef,
  );
  if (split?.body.t !== "section") return null;
  const options = (split.actions as Extract<UINode, { t: "actions" }>).actions;
  const changes = split.body.children.find((c) => c.t === "section");
  const question = interaction.title;
  const title = heading ?? question;
  const answer = (actionId: string) => {
    setSheet(false);
    onRespond({ kind: "action", actionId });
  };
  const variant = (i: number, tone?: string) =>
    i === 0 || tone === "primary" ? "primary" : tone === "danger" ? "danger" : "secondary";
  const showBar = !disabled && !optionsVisible;
  const wrapBtn = "h-auto! min-h-9 min-w-0 py-1.5 text-left leading-tight whitespace-normal!";
  const jump = (el: HTMLElement | null) => scrollTo(el, "start");
  const barContent = mobile ? (
    <>
      <IconButton
        label="Plan start"
        icon={<ArrowUp className="size-4" />}
        className="shrink-0"
        onClick={() => jump(startRef.current)}
      />
      {options.length > 2 ? (
        <>
          <Button
            variant="primary"
            disabled={busy}
            className={cn(wrapBtn, "flex-1")}
            onClick={() => answer(options[0]!.id)}
          >
            {options[0]!.label}
          </Button>
          <Button variant="secondary" className="shrink-0" onClick={() => setSheet(true)}>
            More ({options.length - 1})
          </Button>
        </>
      ) : (
        options.map((o, i) => (
          <Button
            key={o.id}
            variant={variant(i, o.tone)}
            disabled={busy}
            className={cn(wrapBtn, "flex-1")}
            onClick={() => answer(o.id)}
          >
            {o.label}
          </Button>
        ))
      )}
    </>
  ) : (
    // One quiet row: the question, then the first answer and the rest behind one menu, so a long
    // list of options never grows the sticky bar.
    <>
      <IconButton
        label="Plan start"
        icon={<ArrowUp className="size-4" />}
        size="sm"
        onClick={() => jump(startRef.current)}
      />
      <span className="min-w-0 flex-1 truncate text-sm text-muted" title={question}>
        {question}
      </span>
      <div className="flex min-w-0 shrink items-center gap-2">
        {(options.length > 3 ? options.slice(0, 1) : options).map((o, i) => (
          <Button
            key={o.id}
            size="sm"
            variant={variant(i, o.tone)}
            disabled={busy}
            className="max-w-[22rem] min-w-0"
            title={o.label}
            onClick={() => answer(o.id)}
          >
            <span className="truncate">{o.label}</span>
          </Button>
        ))}
        {options.length > 3 && (
          <Menu
            label="More answers"
            side="top"
            align="end"
            items={options.slice(1).map((o) => ({
              id: o.id,
              label: o.label,
              danger: o.tone === "danger",
              disabled: busy,
              onSelect: () => answer(o.id),
            }))}
            trigger={(p) => (
              <Button {...p} size="sm" variant="secondary" className="shrink-0">
                {options.length - 1} more
                <ChevronUp aria-hidden className="size-3.5" />
              </Button>
            )}
          />
        )}
      </div>
    </>
  );
  const moreSheet = (
    <Sheet open={sheet} onClose={() => setSheet(false)} title={question}>
      <div className="flex flex-col gap-2">
        {options.map((o, i) => (
          <Button
            key={o.id}
            block
            variant={variant(i, o.tone)}
            disabled={busy}
            className={wrapBtn}
            onClick={() => answer(o.id)}
          >
            {o.label}
          </Button>
        ))}
      </div>
    </Sheet>
  );
  return (
    <article
      id={id}
      data-testid="document-interaction"
      aria-label={`Question: ${question}`}
      className={cn(
        "@container w-full min-w-0 self-stretch border-t border-border",

        className,
      )}
    >
      <header
        className={cn(
          "z-10 flex min-w-0 items-center gap-2 border-b border-border bg-bg px-4 py-2 md:px-6",
          sticky && (flush ? "md:sticky md:top-0" : "max-md:static md:sticky md:-top-3"),
        )}
      >
        <h3 className="min-w-0 flex-1 truncate text-callout leading-snug font-semibold md:text-sm">
          {title}
        </h3>
        {/* A plan shows here only while it waits, which the dock's own header says; while its
            options are off screen the answer bar below stands in for them. */}
      </header>
      {changes && (
        <aside className="mx-4 mt-3 rounded-md bg-warning-soft px-3 py-2 text-sm md:mx-6">
          <UINodeRenderer node={changes} />
        </aside>
      )}
      {/* The contents column follows the card's own width, not the window's: a narrow pane or a
          split view reads as one column. */}
      <div
        className={cn(
          "px-4 py-4 md:px-6",
          sections.length > 0 &&
            "@4xl:grid @4xl:grid-cols-[12rem_minmax(0,1fr)] @4xl:gap-8 @6xl:grid-cols-[15rem_minmax(0,1fr)]",
        )}
      >
        {sections.length > 0 && (
          <nav aria-label="Plan sections" className="hidden @4xl:block">
            <ol className="sticky top-16 flex flex-col gap-0.5 text-sm">
              <li>
                <button
                  type="button"
                  className="block w-full truncate rounded-sm px-2 py-1 text-left text-muted hover:text-text"
                  onClick={() => jump(startRef.current)}
                >
                  Start
                </button>
              </li>
              {sections.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-current={active === s.id}
                    className="block w-full truncate rounded-sm px-2 py-1 text-left text-muted hover:text-text aria-[current=true]:bg-surface-2 aria-[current=true]:font-medium aria-[current=true]:text-text"
                    onClick={() => {
                      pinSection(s.id);
                      jump(
                        bodyRef.current?.querySelector<HTMLElement>(`#${CSS.escape(s.id)}`) ?? null,
                      );
                    }}
                  >
                    {s.text}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div ref={startRef} className="min-w-0 scroll-mt-14">
          <div
            ref={bodyRef}
            className="pifi-prose-compact max-w-[72ch] min-w-0 [&_h2]:scroll-mt-14"
          >
            <Markdown text={rest} headingIds className="text-inherit" />
          </div>
        </div>
      </div>
      <section
        ref={optionsRef}
        data-testid="plan-options"
        aria-label={question}
        className="border-t border-border px-4 py-3 md:px-6"
      >
        <p className="mb-2 text-sm font-medium">{question}</p>
        {disabled && disabledReason && <p className="text-sm text-muted">{disabledReason}</p>}
        {!disabled && (
          <div className="flex min-w-0 flex-col gap-2 md:flex-row md:flex-wrap">
            {options.map((o, i) => (
              <Button
                key={o.id}
                variant={variant(i, o.tone)}
                size="md"
                disabled={busy}
                className={cn(wrapBtn, "md:text-center")}
                onClick={() => answer(o.id)}
              >
                {o.label}
              </Button>
            ))}
          </div>
        )}
        <TextLink
          size="xs"
          className="mt-2"
          icon={<ArrowUp aria-hidden className="size-3.5" />}
          onClick={() => jump(startRef.current)}
        >
          Back to the plan start
        </TextLink>
      </section>
      {busy && (
        <p role="status" className="px-4 py-2 text-sm text-muted md:px-6">
          Sending answer… waiting for the host to confirm.
        </p>
      )}
      {failure && <div className="px-4 pb-3 md:px-6">{failure}</div>}
      {showBar && (
        <div
          data-testid="answer-bar"
          className={cn(
            "z-10 flex min-w-0 items-center gap-2 border-t border-border bg-bg px-4 py-2 md:gap-3 md:px-6",
            sticky && !flush ? "sticky -bottom-3" : "sticky bottom-0",
          )}
        >
          {barContent}
        </div>
      )}
      {moreSheet}
    </article>
  );
}
