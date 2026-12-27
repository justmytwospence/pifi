import { isLiveRuntime, isSuggestionSignal, type Session } from "@pifi/protocol";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSchemeTheme } from "../../app/theme";
import { Button } from "../../components/ui/Button";
import { copyText } from "../../components/ui/Copy";
import { toast } from "../../components/ui/Toast";
import { cn } from "../../lib/cn";
import { useConnectionState, useSyncStore } from "../../sync/store";
import { useComposerOffer } from "./AdapterSlots";
import { currentSuggestion } from "./model";
import {
  applyModifiers,
  fitFontSize,
  fromBase64,
  KEY_BAR,
  terminalSocketUrl,
  toBase64,
} from "./terminalKeys";

interface Size {
  cols: number;
  rows: number;
  owner: boolean;
}

/** A shell offer accepted from this view, on this connection. */
interface Accepted {
  adapterId?: string;
  accept: string;
  text: string;
  /** The signal Pi published for it since: the only one Submit may send. */
  submit?: string;
}

/** Signals already sent. Each is good once, also after a reconnect or in a new view. */
const sentSignals = new Set<string>();

/** Pi's editor may turn a tab into spaces: the accepted text is the same command but for those. */
const sameCommand = (a: string, b: string) => a.replace(/\s+/g, " ") === b.replace(/\s+/g, " ");

/** Pi's terminal in the browser: output, typing, a key bar for touch screens, size ownership. */
export function TerminalView({ session }: { session: Session }) {
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const sizeRef = useRef<Size>({ cols: 80, rows: 24, owner: false });
  const mods = useRef({ ctrl: false, alt: false });
  const [size, setSize] = useState<Size>({ cols: 80, rows: 24, owner: false });
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  // The host answered on this connection: keys sent now reach Pi.
  const [attached, setAttached] = useState(false);
  // A suggestion the user put in Pi's editor from here, still to be submitted.
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Pi's TUI draws for a dark background, so the terminal always uses the dark theme.
  const termTheme = useSchemeTheme("dark").terminal ?? {
    background: "#000000",
    foreground: "#ffffff",
  };
  const termThemeRef = useRef(termTheme);
  termThemeRef.current = termTheme;
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = termTheme;
  }, [termTheme]);
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  // Who else has the terminal open, as last reported: read when this view connects.
  const viewersRef = useRef(session.viewers);
  viewersRef.current = session.viewers;

  const send = useCallback((msg: object) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);
  const sendInput = useCallback(
    (data: string) => {
      send({ t: "in", d: toBase64(applyModifiers(data, mods.current)) });
      mods.current = { ctrl: false, alt: false };
      setCtrl(false);
      setAlt(false);
    },
    [send],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnect on attempt or session change
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setClosed(null);
    // Nothing carries over to another connection: nothing is ever sent again for the user.
    setAttached(false);
    setAccepted(null);
    const term = new Terminal({
      fontSize: 13,
      scrollback: 5000,
      cursorBlink: true,
      theme: termThemeRef.current,
      fontFamily:
        getComputedStyle(document.documentElement).getPropertyValue("--font-mono") || "monospace",
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;
    const dims = fit.proposeDimensions();
    const cols = Math.max(10, dims?.cols ?? 80);
    const rows = Math.max(5, dims?.rows ?? 24);
    // Nobody else has it open: this browser takes the size once it is attached, as if it had
    // pressed "Fit to this screen". Unknown viewers (older hosts) leave the size alone.
    let fitOnAttach = Array.isArray(viewersRef.current) && viewersRef.current.length === 0;
    const ws = new WebSocket(terminalSocketUrl(location, session.id, cols, rows));
    wsRef.current = ws;

    const cellWidth = () => {
      const w = (
        term as unknown as {
          _core?: { _renderService?: { dimensions?: { css?: { cell?: { width?: number } } } } };
        }
      )._core?._renderService?.dimensions?.css?.cell?.width;
      return typeof w === "number" && w > 0 ? w : 7.8;
    };
    const applySize = (s: Size) => {
      sizeRef.current = s;
      setSize(s);
      if (s.owner) {
        term.options.fontSize = 13;
        fit.fit();
      } else {
        term.options.fontSize = 13;
        term.resize(s.cols, s.rows);
        term.options.fontSize = fitFontSize(el.clientWidth, s.cols, cellWidth());
      }
    };
    ws.onmessage = (ev) => {
      let msg: {
        t?: string;
        d?: string;
        reason?: string;
        cols?: number;
        rows?: number;
        owner?: boolean;
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.t === "out" || msg.t === "size") setAttached(true);
      if (msg.t === "out" && msg.d) term.write(fromBase64(msg.d));
      else if (msg.t === "size" && msg.cols && msg.rows) {
        applySize({ cols: msg.cols, rows: msg.rows, owner: msg.owner === true });
        if (fitOnAttach) {
          fitOnAttach = false;
          if (msg.owner !== true) {
            term.options.fontSize = 13;
            fit.fit();
            send({ t: "claim" });
            send({ t: "resize", cols: term.cols, rows: term.rows });
          }
        }
      } else if (msg.t === "closed") setClosed(msg.reason ?? "closed");
    };
    ws.onclose = () => setClosed((c) => c ?? "connection lost");
    const data = term.onData((d) => {
      // Submitted from the keyboard: there is nothing left for the Submit button to send.
      if (d.includes("\r")) setAccepted(null);
      sendInput(d);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      if (sizeRef.current.owner) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          fit.fit();
          send({ t: "resize", cols: term.cols, rows: term.rows });
        }, 100);
      } else {
        term.options.fontSize = fitFontSize(el.clientWidth, sizeRef.current.cols, cellWidth());
      }
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
      data.dispose();
      ws.onclose = null;
      ws.onmessage = null;
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [session.id, attempt]);

  const claim = () => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    term.options.fontSize = 13;
    fit.fit();
    send({ t: "claim" });
    send({ t: "resize", cols: term.cols, rows: term.rows });
  };
  const keep = (e: React.PointerEvent) => e.preventDefault();

  const items = useSyncStore((s) => s.transcripts[session.id]?.items);
  const hostName = useSyncStore((s) => s.hosts[session.hostId]?.name) ?? "this session's host";
  const { offer, dismiss } = useComposerOffer(session, currentSuggestion(items ?? []));
  const live = useConnectionState() === "live";
  const usable =
    !session.readOnly &&
    session.archivedAt === null &&
    session.connectivity === "connected" &&
    isLiveRuntime(session.runtime);
  const handoff = usable && offer?.command ? offer : null;
  // The offer is only known to stand while this app hears from the coordinator.
  const writable = usable && live && attached && closed === null;
  const armed = !!accepted?.submit && accepted.submit === handoff?.submit;
  useEffect(() => {
    if (!accepted) return;
    if (!writable) setAccepted(null);
    else if (accepted.submit) {
      // Submitted, edited or replaced: that step is over.
      if (offer?.submit !== accepted.submit) setAccepted(null);
    } else if (offer?.submit) {
      const same = offer.adapterId === accepted.adapterId && sameCommand(offer.text, accepted.text);
      setAccepted(same ? { ...accepted, submit: offer.submit } : null);
    } else if (offer?.accept && offer.accept !== accepted.accept) setAccepted(null);
    // Otherwise Pi has withdrawn the offer and not yet published what is left to submit.
  }, [accepted, offer, writable]);
  // Never leave an armed Submit button around when returning from a different task.
  useEffect(() => {
    const disarm = () => setAccepted(null);
    document.addEventListener("visibilitychange", disarm);
    window.addEventListener("blur", disarm);
    return () => {
      document.removeEventListener("visibilitychange", disarm);
      window.removeEventListener("blur", disarm);
    };
  }, []);
  /**
   * Send an offer's own signal, because the user pressed its button. Never a key and never the
   * command's text: Pi's plugin decides whether that step is still open.
   */
  const press = (signal: string | undefined): boolean => {
    if (!isSuggestionSignal(signal) || sentSignals.has(signal)) return false;
    if (document.visibilityState !== "visible") return false;
    const ws = wsRef.current;
    if (!writable || ws?.readyState !== WebSocket.OPEN) {
      toast.error("The terminal is not connected. Nothing was sent.");
      return false;
    }
    sentSignals.add(signal);
    send({ t: "in", d: toBase64(signal) });
    return true;
  };
  const acceptSent = !!handoff?.accept && sentSignals.has(handoff.accept);
  const canAccept = writable && !!handoff?.accept && !acceptSent;
  const canSubmit = writable && armed && !sentSignals.has(accepted.submit!);
  const hint = handoff?.submit
    ? armed
      ? "Check the command in the terminal, then submit it."
      : "The command was accepted in Pi's editor. Check it in the terminal and press Enter there."
    : handoff?.accept
      ? acceptSent
        ? "Sent to Pi. If the command is not in its editor, accept it in the terminal."
        : "Accept puts the command in Pi's editor. Nothing runs until you submit."
      : "Copy the command, or accept Pi's suggestion in the terminal.";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-bg" data-testid="terminal-view">
      <div
        data-testid="terminal-toolbar"
        className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-1.5 text-xs text-muted"
      >
        <span>
          {size.cols}×{size.rows}
        </span>
        {size.owner ? (
          <span>Sized for this screen</span>
        ) : (
          <Button size="sm" onClick={claim}>
            Fit to this screen
          </Button>
        )}
        {closed && (
          <>
            <span className="text-danger">Terminal closed: {closed}</span>
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Reconnect
            </Button>
          </>
        )}
      </div>
      {handoff?.command && (
        <section
          aria-label="Suggested command"
          data-testid="terminal-handoff"
          className="flex shrink-0 flex-col gap-2 border-b border-border bg-surface px-3 py-2"
        >
          <p className="truncate text-xs text-muted">Suggested command for {hostName}</p>
          <pre className="max-h-32 overflow-y-auto rounded-md bg-surface-2 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {handoff.command}
          </pre>
          <p className="text-xs text-muted">{hint}</p>
          <div className="flex flex-wrap items-center gap-2">
            {(handoff.accept || handoff.submit) && (
              <>
                <Button
                  size="sm"
                  variant={handoff.accept ? "primary" : "secondary"}
                  disabled={!canAccept}
                  onPointerDown={keep}
                  onClick={() => {
                    const { adapterId, accept, text } = handoff;
                    if (accept && press(accept)) setAccepted({ adapterId, accept, text });
                  }}
                >
                  Accept draft
                </Button>
                <Button
                  size="sm"
                  variant={handoff.submit ? "primary" : "secondary"}
                  disabled={!canSubmit}
                  onPointerDown={keep}
                  onClick={() => {
                    if (!armed || !press(handoff.submit)) return;
                    setAccepted(null);
                    dismiss(handoff.key);
                  }}
                >
                  Submit
                </Button>
              </>
            )}
            <Button
              size="sm"
              onPointerDown={keep}
              onClick={() => void copyText(handoff.command!, "Command copied")}
            >
              Copy
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onPointerDown={keep}
              onClick={() => {
                setAccepted(null);
                dismiss(handoff.key);
              }}
            >
              Dismiss
            </Button>
          </div>
        </section>
      )}
      <div
        ref={box}
        className="min-h-0 min-w-0 flex-1 overflow-hidden p-1"
        style={{ background: termTheme.background }}
      />
      {coarse && (
        <div
          data-testid="terminal-keybar"
          className="flex shrink-0 flex-wrap gap-1 border-t border-border bg-surface p-1"
        >
          {KEY_BAR.map((k) => (
            <Button key={k.label} size="sm" onPointerDown={keep} onClick={() => sendInput(k.data)}>
              {k.label}
            </Button>
          ))}
          {(["ctrl", "alt"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === "ctrl" ? ctrl : alt}
              onPointerDown={keep}
              onClick={() => {
                mods.current = { ...mods.current, [m]: !mods.current[m] };
                if (m === "ctrl") setCtrl(mods.current.ctrl);
                else setAlt(mods.current.alt);
              }}
              className={cn(
                "tap rounded-md border border-border px-3 text-sm",
                (m === "ctrl" ? ctrl : alt) && "bg-accent text-accent-fg",
              )}
            >
              {m === "ctrl" ? "Ctrl" : "Alt"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
