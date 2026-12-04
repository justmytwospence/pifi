import type { ReactNode } from "react";
import { Dialog } from "../../components/ui/Overlay";
import { usePrefs } from "../../prefs";
import { formatExtensionKeys, useExtensionShortcuts } from "../palette/extensionShortcuts";
import { usePalette } from "../palette/registry";
import { ACTIONS, type ActionId } from "./actions";
import { DEFAULT_BINDINGS } from "./defaults";
import { useKeymap } from "./keymap";
import { formatChord, parseChord } from "./keys";
import { isMac } from "./platform";

function Row({ label, keys }: { label: string; keys: ReactNode }) {
  return (
    <li className="flex justify-between gap-4">
      <span>{label}</span>
      <kbd className="shrink-0 text-right text-muted">{keys}</kbd>
    </li>
  );
}

export function KeyboardHelp() {
  const open = usePalette((s) => s.helpOpen);
  const setOpen = usePalette((s) => s.setHelpOpen);
  const vim = usePrefs((s) => s.vimNavigation);
  const vimEditing = usePrefs((s) => s.vimEditing);
  const set = usePrefs((s) => s.set);
  const mac = isMac();
  const keymap = useKeymap();
  const extensions = useExtensionShortcuts((s) => s.shortcuts);

  const chords = (map: Map<string, ActionId>) =>
    [...map.entries()].map(([id, action]) => {
      const chord = parseChord(id, mac);
      return { action, keys: chord ? formatChord(chord, mac) : id };
    });
  const grouped = (rows: { action: ActionId; keys: string }[]) => {
    const byAction = new Map<ActionId, string[]>();
    for (const r of rows) byAction.set(r.action, [...(byAction.get(r.action) ?? []), r.keys]);
    return [...byAction.entries()];
  };
  const globalRows = grouped(chords(keymap.global)).filter(([a]) => !a.startsWith("session.goto."));
  const promptRows = grouped(chords(keymap.composer));
  const normalRows = new Map<ActionId, string[]>();
  for (const [seq, entry] of keymap.normal) {
    const action = typeof entry === "string" ? entry : entry.prefix;
    normalRows.set(action, [...(normalRows.get(action) ?? []), seq]);
  }
  const leaderRows = [...keymap.leader.entries()];
  const shadowedLabel = (action: ActionId) => ACTIONS[action].label;

  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts">
      <div className="space-y-5 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={vim}
            onChange={(e) => set("vimNavigation", e.target.checked)}
          />
          Vim-style navigation
        </label>
        <label className="flex items-center gap-2">
          Vim editing in the prompt box
          <select
            value={vimEditing}
            onChange={(e) => set("vimEditing", e.target.value as typeof vimEditing)}
            className="rounded border border-border bg-surface px-1 py-0.5"
          >
            <option value="pi">Follow Pi</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </label>
        <p className="text-muted">
          Vim editing makes the prompt box modal; other text fields keep normal editing and
          terminals own their keys. Enter activates only a focused control; Escape dismisses
          overlays or leaves a field without clearing drafts.
        </p>
        <section aria-label="Global shortcuts">
          <h3 className="mb-2 font-semibold">Everywhere</h3>
          <ul className="space-y-1">
            {globalRows.map(([action, keys]) => (
              <Row key={action} label={ACTIONS[action].label} keys={keys.join(" / ")} />
            ))}
            <Row label="Session N in the sidebar" keys={mac ? "⌥1 … ⌥9" : "Alt+1 … Alt+9"} />
            <Row label="Dismiss top overlay / leave a field" keys="Esc" />
          </ul>
          <p className="mt-2 text-xs text-muted">Alt keys also work in the terminal.</p>
        </section>
        <section aria-label="Prompt box shortcuts">
          <h3 className="mb-2 font-semibold">Prompt box</h3>
          <ul className="space-y-1">
            {promptRows.map(([action, keys]) => (
              <Row key={action} label={ACTIONS[action].label} keys={keys.join(" / ")} />
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">
            {keymap.piSource.fromHost
              ? `From Pi keybindings on ${keymap.piSource.hostName ?? "this host"}.`
              : "Pi defaults."}
          </p>
        </section>
        {extensions.length > 0 && (
          <section aria-label="This session's extensions">
            <h3 className="mb-2 font-semibold">This session's extensions</h3>
            <ul className="space-y-1">
              {extensions.map((entry) => (
                <Row
                  key={`${entry.keys}:${entry.title}`}
                  label={entry.title}
                  keys={formatExtensionKeys(entry.keys, mac)}
                />
              ))}
            </ul>
          </section>
        )}
        <section aria-label="Vim shortcuts" className={vim ? "" : "opacity-50"}>
          <h3 className="mb-2 font-semibold">Outside text fields (Vim)</h3>
          <ul className="space-y-1">
            {(Object.keys(DEFAULT_BINDINGS.normal) as ActionId[]).map((action) => {
              const keys = normalRows.get(action);
              return keys ? (
                <Row key={action} label={ACTIONS[action].label} keys={keys.join(" / ")} />
              ) : null;
            })}
          </ul>
        </section>
        <section aria-label="Leader shortcuts" className={vim ? "" : "opacity-50"}>
          <h3 className="mb-2 font-semibold">
            Leader ({mac ? "Space or ⌥Space" : "Space or Alt+Space"}, then)
          </h3>
          <ul className="space-y-1">
            {leaderRows.map(([key, action]) => (
              <Row key={key} label={ACTIONS[action].label} keys={key} />
            ))}
            <Row label="Go to… (c b a t q o s)" keys="g" />
            <Row label="This session's extensions" keys="x" />
          </ul>
        </section>
        {keymap.shadowed.length > 0 && (
          <section aria-label="Taken by PiFi">
            <h3 className="mb-2 font-semibold">Taken by PiFi</h3>
            <ul className="space-y-1 text-muted">
              {keymap.shadowed.map((s) => (
                <li key={`${s.context}:${s.action}:${s.key}`}>
                  {shadowedLabel(s.action)} {s.key} is used by {shadowedLabel(s.by)}.
                </li>
              ))}
            </ul>
          </section>
        )}
        <section aria-label="Palette and widgets">
          <h3 className="mb-2 font-semibold">Lists</h3>
          <ul className="space-y-1">
            <Row label="Next / previous palette result" keys="Ctrl+j/n · Ctrl+k/p" />
            <Row label="Activate a focused result" keys="Enter" />
            <Row label="Move through tabs or files" keys="Arrows" />
            <Row label="Move between controls" keys="Tab / Shift+Tab" />
          </ul>
        </section>
      </div>
    </Dialog>
  );
}
