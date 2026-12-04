import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { registerKeyboardLayer } from "../../components/ui/keyboardLayers";
import { formatExtensionKeys, useExtensionShortcuts } from "../palette/extensionShortcuts";
import { ACTIONS, type ActionId } from "./actions";
import { hasCommand, useCommandHandlers } from "./commands";
import { LEADER_GO } from "./defaults";
import { useKeymap } from "./keymap";
import { useLeader } from "./overlays";
import { isMac } from "./platform";
import { currentSessionId, runAction } from "./runAction";

const COMMANDS: Partial<Record<ActionId, string>> = {
  "session.rename": "session.rename",
  "session.stop": "session.stop",
  "composer.modelPicker": "composer.modelPicker",
  "composer.cycleThinking": "composer.cycleThinking",
  "inspector.toggle": "inspector.toggle",
  "inspector.tab.changes": "inspector.tab",
  "inspector.tab.history": "inspector.tab",
  "inspector.tab.files": "inspector.tab",
  "inspector.tab.task": "inspector.tab",
  "inspector.tab.pr": "inspector.tab",
};

function available(action: ActionId): boolean {
  const command = COMMANDS[action];
  if (command) return hasCommand(command);
  if (action === "session.archive") return currentSessionId() !== null;
  return true;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** The Space menu: what a key does next, listed as you go (which-key). */
export function LeaderMenu() {
  const isOpen = useLeader((s) => s.isOpen);
  const path = useLeader((s) => s.path);
  const close = useLeader((s) => s.close);
  const keymap = useKeymap();
  const navigate = useNavigate();
  const extensions = useExtensionShortcuts((s) => s.shortcuts);
  useCommandHandlers((s) => s.providers);
  const root = useRef<HTMLDivElement>(null);
  const mac = isMac();

  const rootItems = [...keymap.leader.entries()].filter(([, a]) => available(a));
  const items =
    path === "g"
      ? Object.entries(LEADER_GO).map(([k, a]) => [k, ACTIONS[a].label] as const)
      : path === "x"
        ? extensions.map((e, i) => [LETTERS[i] ?? "", e.title] as const).filter(([k]) => k)
        : [
            ...rootItems.map(([k, a]) => [k, ACTIONS[a].label] as const),
            ["g", "Go to…"] as const,
            ...(extensions.length > 0 ? ([["x", "This session's extensions"]] as const) : []),
          ];

  useEffect(() => {
    if (!isOpen) return;
    const unregister = registerKeyboardLayer({ root, onEscape: close, trapsFocus: false });
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === "Escape") return;
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const store = useLeader.getState();
      if (e.key === "Backspace") {
        store.setPath("root");
        return;
      }
      const key = e.key;
      if (store.path === "root") {
        if (key === "g") return store.setPath("g");
        if (key === "x" && extensions.length > 0) return store.setPath("x");
        const action = keymap.leader.get(key);
        if (action && available(action)) {
          close();
          runAction(action, { navigate, target: null });
        }
        return;
      }
      if (store.path === "g") {
        const action = LEADER_GO[key];
        if (action) {
          close();
          runAction(action, { navigate, target: null });
        }
        return;
      }
      const ext = extensions[LETTERS.indexOf(key)];
      if (ext?.run) {
        close();
        ext.run();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      unregister();
    };
  }, [isOpen, close, keymap, navigate, extensions]);

  if (!isOpen) return null;
  const heading = path === "g" ? "Go to" : path === "x" ? "Extensions" : "Leader";
  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Leader keys"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[80] flex justify-center px-4"
    >
      <div className="max-h-[60dvh] max-w-xl overflow-y-auto rounded-xl border border-border bg-surface p-3 shadow-pop">
        <h2 className="mb-2 text-xs font-semibold text-muted uppercase">{heading}</h2>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
          {items.map(([key, label]) => (
            <li key={key + label} className="flex min-w-0 items-center gap-2">
              <kbd className="rounded bg-surface-2 px-1.5 text-xs font-semibold">{key}</kbd>
              <span className="truncate">{label}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">
          {path === "root" ? "Esc closes" : "Backspace goes back, Esc closes"}
          {path === "x" &&
            extensions.length > 0 &&
            ` · ${extensions.map((e) => formatExtensionKeys(e.keys, mac)).join(", ")}`}
        </p>
      </div>
    </div>
  );
}
