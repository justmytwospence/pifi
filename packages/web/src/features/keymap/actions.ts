/** Every keyboard action PiFi knows, by stable id. Keys are bound to these, never to code. */

export type ActionGroup = "Sessions" | "Panes" | "App" | "Transcript" | "Prompt box" | "Marks";

const GOTO = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export type ActionId =
  | "session.switch"
  | "session.nextAttention"
  | "session.back"
  | "session.forward"
  | "session.alternate"
  | "session.nextInList"
  | "session.previousInList"
  | `session.goto.${(typeof GOTO)[number]}`
  | "session.new"
  | "session.rename"
  | "session.archive"
  | "session.reopenArchived"
  | "session.stop"
  | "pane.left"
  | "pane.right"
  | "nav.next"
  | "nav.previous"
  | "nav.left"
  | "nav.right"
  | "nav.first"
  | "nav.last"
  | "nav.search"
  | "nav.composer"
  | "go.code"
  | "go.board"
  | "go.attention"
  | "go.tasks"
  | "go.queue"
  | "go.automations"
  | "go.time"
  | "go.settings"
  | "app.palette"
  | "app.leader"
  | "app.help"
  | "app.hints"
  | "view.toggleTerminal"
  | "inspector.toggle"
  | "inspector.nextTab"
  | "inspector.previousTab"
  | "inspector.tab.changes"
  | "inspector.tab.history"
  | "inspector.tab.files"
  | "inspector.tab.task"
  | "inspector.tab.pr"
  | "viewer.closeTab"
  | "transcript.previousCheckpoint"
  | "transcript.nextCheckpoint"
  | "transcript.top"
  | "transcript.bottom"
  | "transcript.pageUp"
  | "transcript.pageDown"
  | "transcript.halfPageUp"
  | "transcript.halfPageDown"
  | "transcript.fold.toggle"
  | "transcript.fold.open"
  | "transcript.fold.close"
  | "transcript.fold.openAll"
  | "transcript.fold.closeAll"
  | "transcript.toggleThinking"
  | "transcript.toggleTools"
  | "transcript.yank"
  | "composer.followUp"
  | "composer.dequeue"
  | "composer.historyPrevious"
  | "composer.historyNext"
  | "composer.modelPicker"
  | "composer.cycleThinking"
  | "marks.set"
  | "marks.jump";

export const ACTIONS: Record<ActionId, { label: string; group: ActionGroup }> = {
  "session.switch": { label: "Go to session (with a preview)", group: "Sessions" },
  "session.nextAttention": { label: "Next session that needs you", group: "Sessions" },
  "session.back": { label: "Back to the previous session", group: "Sessions" },
  "session.forward": { label: "Forward again", group: "Sessions" },
  "session.alternate": { label: "Alternate session", group: "Sessions" },
  "session.nextInList": { label: "Next session in the sidebar", group: "Sessions" },
  "session.previousInList": { label: "Previous session in the sidebar", group: "Sessions" },
  "session.goto.1": { label: "Session 1 in the sidebar", group: "Sessions" },
  "session.goto.2": { label: "Session 2 in the sidebar", group: "Sessions" },
  "session.goto.3": { label: "Session 3 in the sidebar", group: "Sessions" },
  "session.goto.4": { label: "Session 4 in the sidebar", group: "Sessions" },
  "session.goto.5": { label: "Session 5 in the sidebar", group: "Sessions" },
  "session.goto.6": { label: "Session 6 in the sidebar", group: "Sessions" },
  "session.goto.7": { label: "Session 7 in the sidebar", group: "Sessions" },
  "session.goto.8": { label: "Session 8 in the sidebar", group: "Sessions" },
  "session.goto.9": { label: "Session 9 in the sidebar", group: "Sessions" },
  "session.new": { label: "New session", group: "Sessions" },
  "session.rename": { label: "Rename session", group: "Sessions" },
  "session.archive": { label: "Archive session", group: "Sessions" },
  "session.reopenArchived": { label: "Reopen the last archived session", group: "Sessions" },
  "session.stop": { label: "Stop the turn", group: "Sessions" },
  "pane.left": { label: "Previous pane", group: "Panes" },
  "pane.right": { label: "Next pane", group: "Panes" },
  "nav.next": { label: "Next item", group: "Panes" },
  "nav.previous": { label: "Previous item", group: "Panes" },
  "nav.left": { label: "Previous pane or column", group: "Panes" },
  "nav.right": { label: "Next pane or column", group: "Panes" },
  "nav.first": { label: "First item or transcript top", group: "Panes" },
  "nav.last": { label: "Last item or transcript bottom", group: "Panes" },
  "nav.search": { label: "Search this view", group: "Panes" },
  "nav.composer": { label: "Focus the prompt box", group: "Panes" },
  "go.code": { label: "Go to Sessions", group: "App" },
  "go.board": { label: "Go to Board", group: "App" },
  "go.attention": { label: "Go to Attention", group: "App" },
  "go.tasks": { label: "Go to Tasks", group: "App" },
  "go.queue": { label: "Go to Queue", group: "App" },
  "go.automations": { label: "Go to Automations", group: "App" },
  "go.time": { label: "Go to Time", group: "App" },
  "go.settings": { label: "Go to Settings", group: "App" },
  "app.palette": { label: "Command palette", group: "App" },
  "app.leader": { label: "Leader menu", group: "App" },
  "app.help": { label: "Keyboard shortcuts", group: "App" },
  "app.hints": { label: "Link hints", group: "App" },
  "view.toggleTerminal": { label: "Toggle terminal", group: "App" },
  "inspector.toggle": { label: "Show or hide the inspector", group: "Panes" },
  "inspector.nextTab": { label: "Next inspector tab", group: "Panes" },
  "inspector.previousTab": { label: "Previous inspector tab", group: "Panes" },
  "inspector.tab.changes": { label: "Inspector: Changes", group: "Panes" },
  "inspector.tab.history": { label: "Inspector: History", group: "Panes" },
  "inspector.tab.files": { label: "Inspector: Files", group: "Panes" },
  "inspector.tab.task": { label: "Inspector: Details", group: "Panes" },
  "inspector.tab.pr": { label: "Inspector: Pull request", group: "Panes" },
  "viewer.closeTab": { label: "Close file tab", group: "Panes" },
  "transcript.previousCheckpoint": { label: "Previous prompt", group: "Transcript" },
  "transcript.nextCheckpoint": { label: "Next prompt", group: "Transcript" },
  "transcript.top": { label: "Transcript top", group: "Transcript" },
  "transcript.bottom": { label: "Transcript bottom", group: "Transcript" },
  "transcript.pageUp": { label: "Transcript page up", group: "Transcript" },
  "transcript.pageDown": { label: "Transcript page down", group: "Transcript" },
  "transcript.halfPageUp": { label: "Transcript half page up", group: "Transcript" },
  "transcript.halfPageDown": { label: "Transcript half page down", group: "Transcript" },
  "transcript.fold.toggle": { label: "Fold or unfold", group: "Transcript" },
  "transcript.fold.open": { label: "Unfold", group: "Transcript" },
  "transcript.fold.close": { label: "Fold", group: "Transcript" },
  "transcript.fold.openAll": { label: "Unfold everything", group: "Transcript" },
  "transcript.fold.closeAll": { label: "Fold everything", group: "Transcript" },
  "transcript.toggleThinking": { label: "Show or hide thinking", group: "Transcript" },
  "transcript.toggleTools": { label: "Expand or collapse tool output", group: "Transcript" },
  "transcript.yank": { label: "Copy the focused message", group: "Transcript" },
  "composer.followUp": { label: "Queue as follow-up", group: "Prompt box" },
  "composer.dequeue": { label: "Edit queued messages", group: "Prompt box" },
  "composer.historyPrevious": { label: "Older prompt", group: "Prompt box" },
  "composer.historyNext": { label: "Newer prompt", group: "Prompt box" },
  "composer.modelPicker": { label: "Choose model", group: "Prompt box" },
  "composer.cycleThinking": { label: "Cycle effort", group: "Prompt box" },
  "marks.set": { label: "Mark this session", group: "Marks" },
  "marks.jump": { label: "Jump to a mark", group: "Marks" },
};

export const isActionId = (id: string): id is ActionId => Object.hasOwn(ACTIONS, id);
