# Glossary

The words PiFi uses for sessions and the terminals that show them, one line each. [The model](model.md) shows how the larger pieces (branches, scopes, hosts, clients) fit together.

| Term | Meaning |
|---|---|
| **Session** | One Pi conversation in a workspace on one host, as PiFi tracks it; each branch has one primary session and may have extras ([sessions.md](sessions.md)). |
| **Held** | A session whose Pi runs in PiFi's terminal holder, a detached process that outlives the host agent and every terminal showing it ([terminal-sessions.md](terminal-sessions.md)). |
| **View** | A terminal attached to a held session's Pi (`pifi tui`, the `pifi run` that started it, a mirror's tab, the web app's terminal); closing it only detaches ([clients.md](clients.md#views)). |
| **Client** | Anything signed in that shows your work: the web app, the phone, the CLI, or a herdr, tmux, Zellij or Rex session ([clients.md](clients.md)). |
| **Binding** | What PiFi records that a terminal client mirrors: nothing, everything, one project or one scope (`pifi clients bind`, or Settings › Clients) ([clients.md](clients.md#what-a-client-mirrors)). |
| **Dismissed** | A session whose view you closed in a mirroring client: that client does not open it again until it becomes unread after that, or you open it yourself ([clients.md](clients.md#what-a-client-mirrors)). |
| **Launched** | A session you started from a terminal with `pifi run` (`launch: "terminal"`): it keeps local tool permissions and wakes or restarts as it was launched ([terminal-sessions.md](terminal-sessions.md#sessions-you-start-yourself)). |
| **Landed** | A branch whose pull request merged, or whose own commits are in the base branch on origin; its worktree can then be removed ([scopes.md](scopes.md#limits)). |
| **Sleep** | PiFi stopping an idle held session's Pi to free its process, without archiving it; the session shows Asleep and wakes for a message or `pifi tui` ([terminal-sessions.md](terminal-sessions.md#sleep)). |
| **Stop** | Stop (Esc in Pi) ends the current turn and leaves Pi running; a session is **stopped** when its Pi is not running, and a prompt or `pifi tui` resumes it. |
| **Archive** | Letting a session go: it leaves Current for Archived and its Pi stops; quitting Pi, `/new` and the ended-session and landed-worktree rules archive sessions too ([operations.md](operations.md#ended-sessions)). |
