import type { ActionId } from "./actions";

export type KeymapContext = "global" | "normal" | "composer" | "leader";

type Bindings = Partial<Record<ActionId, string[]>>;

/**
 * The default keys. `global` chords work wherever focus is (Alt chords even in the terminal);
 * `normal` sequences work outside text fields (the vim preset); `composer` is PiFi's own prompt
 * box keys (Pi's come from the host's keybindings.json); `leader` are single keys after Space.
 * Order matters: a key already taken in a context goes to the first action that lists it.
 */
export const DEFAULT_BINDINGS: Record<KeymapContext, Bindings> = {
  global: {
    "app.palette": ["mod+k"],
    "session.switch": ["alt+g"],
    "session.nextAttention": ["ctrl+enter", "alt+j"],
    "session.back": ["alt+k"],
    "session.forward": ["alt+shift+k"],
    "session.nextInList": ["ctrl+j"],
    "session.previousInList": ["ctrl+k"],
    "session.goto.1": ["alt+1"],
    "session.goto.2": ["alt+2"],
    "session.goto.3": ["alt+3"],
    "session.goto.4": ["alt+4"],
    "session.goto.5": ["alt+5"],
    "session.goto.6": ["alt+6"],
    "session.goto.7": ["alt+7"],
    "session.goto.8": ["alt+8"],
    "session.goto.9": ["alt+9"],
    "pane.left": ["alt+h"],
    "pane.right": ["alt+l"],
    "app.leader": ["alt+space"],
    "session.new": ["alt+n"],
    "view.toggleTerminal": ["alt+t"],
    "inspector.nextTab": ["alt+]"],
    "inspector.previousTab": ["alt+["],
    "viewer.closeTab": ["alt+w"],
    "go.settings": ["alt+,"],
  },
  normal: {
    "nav.next": ["j"],
    "nav.previous": ["k"],
    "nav.left": ["h"],
    "nav.right": ["l"],
    "nav.first": ["g g"],
    "nav.last": ["G"],
    "nav.search": ["/"],
    "nav.composer": ["i"],
    "app.help": ["?"],
    "app.palette": [":"],
    "app.leader": ["space"],
    "app.hints": ["f"],
    "go.code": ["g c"],
    "go.board": ["g b"],
    "go.attention": ["g a"],
    "go.tasks": ["g t"],
    "go.queue": ["g q"],
    "go.automations": ["g o"],
    "go.time": ["g m"],
    "go.settings": ["g s"],
    "session.archive": ["d d"],
    "session.reopenArchived": ["u"],
    "session.nextAttention": ["] q"],
    "session.back": ["[ q", "ctrl+o"],
    "session.forward": ["ctrl+i"],
    "session.alternate": ["ctrl+6"],
    "transcript.previousCheckpoint": ["ctrl+u", "{"],
    "transcript.nextCheckpoint": ["ctrl+d", "}"],
    "transcript.pageDown": ["ctrl+f"],
    "transcript.pageUp": ["ctrl+b"],
    "transcript.fold.toggle": ["z a"],
    "transcript.fold.open": ["z o"],
    "transcript.fold.close": ["z c"],
    "transcript.fold.closeAll": ["z M"],
    "transcript.fold.openAll": ["z R"],
    "transcript.yank": ["y y"],
    "marks.set": ["m"],
    "marks.jump": ["'", "`"],
  },
  composer: {
    "session.stop": ["ctrl+c"],
  },
  leader: {
    "session.new": ["n"],
    "session.nextAttention": ["j"],
    "session.back": ["k"],
    "session.rename": ["r"],
    "session.archive": ["a"],
    "session.reopenArchived": ["u"],
    "session.stop": ["s"],
    "composer.modelPicker": ["m"],
    "composer.cycleThinking": ["e"],
    "view.toggleTerminal": ["t"],
    "inspector.toggle": ["i"],
    "inspector.tab.changes": ["c"],
    "inspector.tab.history": ["h"],
    "inspector.tab.files": ["f"],
    "inspector.tab.task": ["d"],
    "inspector.tab.pr": ["p"],
    "app.help": ["?"],
    "app.palette": [":"],
  },
};

/** Composer checkpoint keys, bound only while the vim preset is on. */
export const COMPOSER_VIM_BINDINGS: Bindings = {
  "transcript.previousCheckpoint": ["ctrl+u"],
  "transcript.nextCheckpoint": ["ctrl+d"],
};

/** The `g` group of the leader menu (not remappable). */
export const LEADER_GO: Record<string, ActionId> = {
  c: "go.code",
  b: "go.board",
  a: "go.attention",
  t: "go.tasks",
  q: "go.queue",
  o: "go.automations",
  m: "go.time",
  s: "go.settings",
};
