import type { NavigateFunction } from "react-router";
import { BACK_STATE } from "../../app/useBackTo";
import { toast } from "../../components/ui/Toast";
import { errorMessage } from "../../sync/api";
import { useSyncStore } from "../../sync/store";
import { codeApi } from "../code/api";
import { isBusy } from "../code/model";
import { archiveWithUndo } from "../code/rowActions";
import { focusComposerWhenReady, handleNavigationAction, visible } from "../palette/navigation";
import { usePalette } from "../palette/registry";
import type { NavigationAction } from "../palette/shortcuts";
import type { ActionId } from "./actions";
import { runCommand } from "./commands";
import { CLOSE_DOCUMENT_EVENT, INSPECTOR_TAB_EVENT, TOGGLE_TERMINAL_EVENT } from "./events";
import {
  alternate,
  historyStep,
  popArchived,
  recordArchived,
  setMark,
  useNavState,
} from "./navState";
import { useHints, useLeader } from "./overlays";
import { attentionCycle, nextInList, sidebarOrder } from "./sessionOrder";
import {
  activeTranscript,
  dispatchTranscript,
  firstEntry,
  fold,
  foldAll,
  lastEntry,
  moveCursor,
  toggleKind,
  yankEntry,
} from "./transcriptKeys";

export interface RunContext {
  navigate: NavigateFunction;
  target: HTMLElement | null;
  arg?: string;
}

const ROUTES: Partial<Record<ActionId, string>> = {
  "go.code": "/code",
  "go.board": "/board",
  "go.attention": "/attention",
  "go.tasks": "/tasks",
  "go.queue": "/queue",
  "go.automations": "/automations",
  "go.time": "/time",
  "go.settings": "/settings",
};

/** The session in the address bar. */
export function currentSessionId(): string | null {
  const m = /^\/code\/([^/]+)/.exec(window.location.pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** Whether the keyboard is in Ask PiFi: its page, its corner panel, or its session's prompt. */
export function inAskPiFi(target: HTMLElement | null): boolean {
  if (/^\/ask(\/|$)/.test(window.location.pathname)) return true;
  if (target?.closest("[data-ask-pifi]")) return true;
  const id =
    target?.closest<HTMLElement>("[data-keyboard-composer]")?.dataset.keyboardComposer ??
    currentSessionId();
  return !!id && useSyncStore.getState().sessions[id]?.role === "overseer";
}

/** Open a session from the keyboard and put the cursor in its prompt box. */
function visit(navigate: NavigateFunction, id: string): void {
  navigate(`/code/${encodeURIComponent(id)}`, { state: BACK_STATE });
  focusComposerWhenReady(id);
}

/** The session an action means: the focused row's, else the open one. */
function targetSession(target: HTMLElement | null): string | null {
  return (
    target?.closest<HTMLElement>("[data-keyboard-opens-composer]")?.dataset.keyboardOpensComposer ??
    currentSessionId()
  );
}

function nextAttention(navigate: NavigateFunction): boolean {
  const s = useSyncStore.getState();
  const [id] = attentionCycle({
    order: sidebarOrder(),
    sessions: s.sessions,
    attention: s.attention,
    interactions: s.interactions,
    visits: useNavState.getState().visits,
    current: currentSessionId(),
  });
  if (!id) {
    toast.info("No other sessions");
    return true;
  }
  visit(navigate, id);
  return true;
}

function archive(navigate: NavigateFunction, target: HTMLElement | null): boolean {
  const id = targetSession(target);
  const session = id ? useSyncStore.getState().sessions[id] : undefined;
  if (!id || !session) return false;
  if (isBusy(session)) {
    toast.info("Stop the session before archiving it");
    return true;
  }
  const next = nextInList(sidebarOrder(), id, 1);
  const wasOpen = currentSessionId() === id;
  void archiveWithUndo(session)
    .then(() => {
      recordArchived(id);
      if (!wasOpen) return;
      if (next && next !== id) visit(navigate, next);
      else navigate("/code");
    })
    .catch(() => undefined);
  return true;
}

function reopen(navigate: NavigateFunction): boolean {
  const id = popArchived();
  if (!id) {
    toast.info("Nothing to reopen");
    return true;
  }
  void codeApi
    .unarchive(id)
    .then((session) => {
      toast.success(`Reopened "${session.title}"`);
      visit(navigate, id);
    })
    .catch((e) => toast.error(errorMessage(e)));
  return true;
}

function focusPane(action: "left" | "right", target: HTMLElement | null): boolean {
  const from = target ?? (document.activeElement as HTMLElement | null);
  if (handleNavigationAction(action, from)) return true;
  const first = [...document.querySelectorAll<HTMLElement>("main [data-keyboard-pane]")].find(
    visible,
  );
  if (!first) return false;
  first.focus({ preventScroll: true });
  return true;
}

/** Run one keyboard action. True when it did something (the key is then consumed). */
export function runAction(action: ActionId, ctx: RunContext): boolean {
  const { navigate, target } = ctx;
  if (action.startsWith("session.goto.")) {
    const id = sidebarOrder()[Number(action.slice("session.goto.".length)) - 1];
    if (!id) return false;
    visit(navigate, id);
    return true;
  }
  const route = ROUTES[action];
  if (route) {
    navigate(route);
    return true;
  }
  switch (action) {
    case "session.switch":
      usePalette.getState().openSessions();
      return true;
    case "session.nextAttention":
      return nextAttention(navigate);
    case "session.back":
    case "session.forward": {
      const id = historyStep(action === "session.back" ? -1 : 1);
      if (!id) {
        toast.info(action === "session.back" ? "Nothing further back" : "Nothing further forward");
        return true;
      }
      visit(navigate, id);
      return true;
    }
    case "session.alternate": {
      const id = alternate();
      if (!id) return false;
      visit(navigate, id);
      return true;
    }
    case "session.nextInList":
    case "session.previousInList": {
      // Ask PiFi is not in the sidebar's list: stepping from it would leave it for the first row.
      if (inAskPiFi(target)) return true;
      const id = nextInList(
        sidebarOrder(),
        currentSessionId(),
        action === "session.nextInList" ? 1 : -1,
      );
      if (!id) return false;
      visit(navigate, id);
      return true;
    }
    case "session.new":
      navigate("/code", { state: { newSession: true, mode: "prompt" } });
      return true;
    case "session.archive":
      return archive(navigate, target);
    case "session.reopenArchived":
      return reopen(navigate);
    case "session.rename":
    case "session.stop":
    case "composer.modelPicker":
    case "composer.cycleThinking":
    case "inspector.toggle":
      return runCommand(action);
    case "inspector.tab.changes":
    case "inspector.tab.history":
    case "inspector.tab.files":
    case "inspector.tab.task":
    case "inspector.tab.pr":
      return runCommand("inspector.tab", action.slice("inspector.tab.".length));
    case "pane.left":
      return focusPane("left", target);
    case "pane.right":
      return focusPane("right", target);
    case "nav.next":
    case "nav.previous":
    case "nav.first":
    case "nav.last": {
      const t = target?.closest<HTMLElement>('[data-keyboard-scroll="transcript"]');
      if (t) {
        if (action === "nav.first") firstEntry(t);
        else if (action === "nav.last") lastEntry(t);
        else moveCursor(t, target, action === "nav.next" ? 1 : -1);
        return true;
      }
      return handleNavigationAction(action.slice("nav.".length) as NavigationAction, target);
    }
    case "nav.left":
    case "nav.right":
      return handleNavigationAction(action.slice("nav.".length) as NavigationAction, target);
    case "nav.search":
      if (!handleNavigationAction("search", target)) usePalette.getState().setOpen(true);
      return true;
    case "nav.composer":
      return handleNavigationAction("composer", target);
    case "app.palette":
      usePalette.getState().setOpen(true);
      return true;
    case "app.help":
      usePalette.getState().setHelpOpen(true);
      return true;
    case "app.leader":
      useLeader.getState().open();
      return true;
    case "app.hints":
      useHints.getState().start();
      return true;
    case "view.toggleTerminal":
      window.dispatchEvent(new CustomEvent(TOGGLE_TERMINAL_EVENT));
      return true;
    case "inspector.nextTab":
    case "inspector.previousTab":
      window.dispatchEvent(
        new CustomEvent(INSPECTOR_TAB_EVENT, { detail: action === "inspector.nextTab" ? 1 : -1 }),
      );
      return true;
    case "viewer.closeTab":
      window.dispatchEvent(new CustomEvent(CLOSE_DOCUMENT_EVENT));
      return true;
    case "transcript.previousCheckpoint":
    case "transcript.nextCheckpoint":
    case "transcript.top":
    case "transcript.bottom":
    case "transcript.pageUp":
    case "transcript.pageDown":
    case "transcript.halfPageUp":
    case "transcript.halfPageDown":
      if (!activeTranscript()) return false;
      dispatchTranscript(
        action.slice("transcript.".length) as Parameters<typeof dispatchTranscript>[0],
      );
      return true;
    case "transcript.toggleThinking":
    case "transcript.toggleTools": {
      const t = activeTranscript();
      if (!t) return false;
      toggleKind(t, action === "transcript.toggleThinking" ? "thinking" : "tools");
      return true;
    }
    case "transcript.fold.toggle":
    case "transcript.fold.open":
    case "transcript.fold.close": {
      const entry = target?.closest<HTMLElement>("[data-transcript-entry]");
      return entry ? fold(entry, action.slice("transcript.fold.".length) as "toggle") : false;
    }
    case "transcript.fold.openAll":
    case "transcript.fold.closeAll": {
      const t = activeTranscript();
      if (!t) return false;
      foldAll(t, action === "transcript.fold.openAll");
      return true;
    }
    case "transcript.yank": {
      const entry = target?.closest<HTMLElement>("[data-transcript-entry]");
      if (!entry) return false;
      yankEntry(entry);
      return true;
    }
    case "marks.set": {
      const id = targetSession(target);
      const session = id ? useSyncStore.getState().sessions[id] : undefined;
      if (!id || !session || !ctx.arg) return false;
      setMark(ctx.arg, id);
      toast.success(`Mark ${ctx.arg}: ${session.title}`);
      return true;
    }
    case "marks.jump": {
      const id = ctx.arg ? useNavState.getState().marks[ctx.arg] : undefined;
      const session = id ? useSyncStore.getState().sessions[id] : undefined;
      if (!id || !session || session.archivedAt !== null) {
        toast.info(`No mark ${ctx.arg ?? ""}`.trim());
        return true;
      }
      visit(navigate, id);
      return true;
    }
    default:
      return false;
  }
}
