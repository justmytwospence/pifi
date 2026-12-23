# Keyboard shortcuts

PiFi is built to run from the keyboard, in the spirit of herdr and tmux but without a prefix key: chords that work everywhere, plus a Vim layer outside text fields. Every key is bound to a named action, listed in the **Keyboard shortcuts** guide (press **?** outside a text field, or use the palette), and any of them can be changed under [Custom keys](#custom-keys). Terminals own their keyboard input, apart from the Alt chords and the palette key. Enter activates only the focused link or button: navigation never sends a message, approves a request or runs an automation by itself.

## Everywhere

Chords work wherever focus is, in the prompt box and the terminal view too (a dialog or menu that is open keeps its own keys). On a Mac `Alt` is Option.

| Keys | Action |
|---|---|
| `Ctrl+J` / `Ctrl+K` | Next / previous session in the sidebar, then the cursor is in its prompt box. Works outside text fields, in the prompt box and in the sidebar search |
| `Ctrl+Enter` or `Alt+J` | The next session that needs you (below) |
| `Alt+G` | [Go to session](#go-to-session): every open session, with what it last said or asks beside the list |
| `Alt+K` / `Alt+Shift+K` | Back to the session you were on before / forward again; `Ctrl+O`, `[ q` and `Ctrl+I` outside text fields, with `Ctrl+6` for the alternate |
| `Alt+1` to `Alt+9` | The Nth session in the sidebar. Hold Alt for a moment and the sidebar shows the digits |
| `Alt+H` / `Alt+L` | Previous / next pane |
| `Alt+Space` | The [leader menu](#leader-menu) |
| `Alt+N` | New session |
| `Alt+T` | Toggle the terminal |
| `Alt+[` / `Alt+]` | Previous / next inspector tab. The arrows beside the tabs go back and forward through what you looked at instead: tabs, files, diffs and steps |
| `Alt+W` | Close the file tab in the viewer |
| `Alt+,` | Settings |
| `Cmd+K` (`Ctrl+K` elsewhere) | Command palette. Start the query with `?` (alone, it suggests questions for the page) to ask PiFi, with this page's session or task as context; the answer shows in the palette (`Tab` asks a follow-up, `Cmd+Enter` continues on the Ask page) |

Off a Mac `Ctrl+K` opens the palette, so "previous session" stays on `Alt+K` there; the guide lists such clashes under "Taken by PiFi".

### Go to session

`Alt+G` (also in the palette, the session menu and More) lists your open sessions in the order you would deal with them: the one that has waited for you longest, then the newest unread result, then what is working, with idle sessions folded behind one row. Type words in any order to match the title, project, branch and host. The selected session's question or last reply shows beside the list, or under it on a phone, where a tap previews and **Open** goes there. Looking changes nothing: a session is marked read, and joins the back and forward history, only when you open it.

**Hide names** shows that list over the whole page with made-up names for every session, project, branch and host, for a screenshot or a call. The same thing keeps the same name. It masks this list only: other screens and your system's notifications are not hidden, and the iOS app, which draws its own bars around the page, does not offer it. **Show names** or Escape ends it.

### Which session is next

`Ctrl+Enter` and `Alt+J` follow an attention queue (the order of herdr's agent cycle): sessions that need input and that you have not opened since they asked come first, then finished or failed sessions you have not read, then sessions that need input and you have seen, then everything else, the one you visited longest ago first. With nothing waiting it simply goes round, so repeated presses visit every session. It only visits the sessions the sidebar shows, with its current filter, scope and search; archived sessions and subagents are skipped. Choose **Sort by › Queue** in the sidebar's View options to see that order as one list: the open session on top, then the one `Ctrl+Enter` goes to next, and so on, in one list. With it, `Alt+2` is the next session too.

## Prompt box

The prompt box follows Pi's own keybindings. PiFi reads `keybindings.json` from the session's host (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`) and re-reads it when it changes; without one it uses Pi's defaults. The guide says which. These Pi actions are mapped:

| Pi action | In PiFi |
|---|---|
| `app.message.followUp` (`Alt+Enter`) | Queue the message as a follow-up while Pi works |
| `app.message.dequeue` (`Alt+Up`) | Take the queued messages back into the box |
| `tui.editor.historyPrevious` / `historyNext` | Older / newer prompt of this session |
| `app.model.select` | Choose the model |
| `app.thinking.cycle` | Cycle the effort level |
| `app.thinking.toggle`, `app.tools.expand` | Show or hide thinking, expand or collapse tool output |
| `tui.altScreen.previousPrompt` / `nextPrompt`, `top`, `bottom`, `pageUp`, `pageDown`, `halfPageUp`, `halfPageDown` | Move through the transcript |

Where a Pi key is also one of PiFi's chords above, PiFi's wins and the guide lists it. Escape keeps leaving the box, `Ctrl+C` stops the turn while Pi works (and does nothing when text is selected), and `Ctrl+U` / `Ctrl+D` jump to the previous / next prompt of the conversation while the Vim preset is on.

Extension shortcuts (`keyboard.shortcut`, [adapters](adapters.md)) cannot take any key PiFi uses, including the prompt box's Pi keys; with stock Pi that includes `Shift+Tab`, exactly as in the terminal.

## Vim layer

Outside text fields and terminals, with **Vim-style navigation** on (the default; Settings > This device > Keyboard, or the guide). It does not change how text fields edit.

| Keys | Action |
|---|---|
| `j` / `k` | Next / previous item. In the transcript they move a cursor over the messages and tool cards |
| `h` / `l` | Previous / next pane or Board column; on focused tabs, previous / next tab |
| `g g` / `G` | First / last item, or transcript top / bottom |
| `Ctrl+D` / `Ctrl+U`, `{` / `}` | Next / previous prompt in the transcript |
| `Ctrl+F` / `Ctrl+B` | Transcript page down / up |
| `/` | Focus this view's search, or open the palette if none is visible |
| `i` | Focus the prompt box |
| `Enter` on a session row | Open it and focus its prompt |
| `g c` `g b` `g a` `g t` `g q` `g o` `g m` `g s` | Go to Sessions, Board, Attention, Tasks, Queue, Automations, Time, Settings |
| `d d` | Archive the session (the focused row, else the open one); a toast offers Undo |
| `u` | Reopen the last session archived from the keyboard or a swipe |
| `] q` | The next session that needs you |
| `[ q`, `Ctrl+O` / `Ctrl+I` | Back / forward through the sessions you opened |
| `z a` `z o` `z c` | Fold, unfold or toggle the focused transcript entry; `z M` folds and `z R` unfolds everything |
| `y y` | Copy the focused transcript entry |
| `m` then a letter, `'` or `` ` `` then a letter | Mark the session, jump to a mark. A marked row shows its letter |
| `f` | Link hints (below) |
| `:` | Command palette |
| `Space` | Leader menu |
| `?` | The shortcuts guide |
| `Esc` | Dismiss the top popup, or leave a text field without clearing it |

Stop has no single-key binding here because it cannot be undone: use the leader menu's `s`, or `Ctrl+C` in the prompt box. A sequence expires after 800 ms and is cancelled by changing focus or route. Navigation never wraps at the end of a list. In Attention the focused row is nonactivating; Tab into its controls to act. File trees support `j/k/h/l`, menus `j/k/G` and tablists `h/l`; these do not change arrows, Home/End or Tab.

## Leader menu

`Space` outside text fields, or `Alt+Space` anywhere, opens a menu at the bottom of the screen that lists what each next key does; Esc closes it and Backspace goes back.

| Key | Action |
|---|---|
| `n` | New session |
| `j` / `k` | Next session that needs you / back |
| `r` / `a` / `u` / `s` | Rename, archive, reopen the last archived, stop |
| `m` / `e` | Choose the model / cycle the effort |
| `t` | Toggle the terminal |
| `i` | Show or hide the inspector; `c` `h` `f` `d` `p` open its Changes, History, Files, Details and PR tabs |
| `g` | Go to: `c b a t q o s` |
| `x` | This session's extension shortcuts, lettered `a`, `b`, `c`... in the order the extension offers them |
| `:` / `?` | Palette / the guide |

Entries that do not apply on this screen are left out.

## Link hints

`f` puts a one- or two-letter label on every link, button and field in view; typing it clicks the button (or focuses the field). Esc, an unknown key, scrolling or a click ends it.

## Custom keys

Settings > This device > Keyboard has a JSON box. Each context maps action ids (shown in the guide's source and the list above) to keys, and a list replaces that action's default keys in that context; an empty list turns it off:

```json
{
  "global": { "session.back": ["alt+b"], "pane.left": [] },
  "normal": { "session.archive": ["X"] },
  "leader": { "session.new": ["N"] },
  "composer": { "session.stop": ["ctrl+x"] }
}
```

- `global` and `composer` take chords in Pi's syntax (`ctrl+shift+x`, `alt+enter`, `mod+k`).
- `normal` takes sequences separated by spaces (`g g`, `z a`, `ctrl+d`); `leader` takes one character.
- The box says what is wrong before it will save. Overrides are per device.

## Palette and widgets

The command palette opens with **Cmd+K** on a Mac or **Ctrl+K** elsewhere. Its search always accepts plain text, including `j`, `k`, `g`, `/` and `?`. Typing always goes into the search, wherever focus is, and one Escape closes the palette in any mode. Results are grouped by kind with the matched letters highlighted; use arrows or **Ctrl+j/n** and **Ctrl+k/p** to select one and Enter to activate it. When Ask PiFi is on, the last row asks it the search as a question. If nothing matches, press Down then Enter to select and send that question; Enter alone does nothing. In the prompt box, Ctrl+j/k/n/p move through an open completion list instead of switching sessions or browsing history, and the first Escape dismisses that list. Native text editing, IME composition, form controls and the Pi terminal are not intercepted by the plain-letter keys.

## Vim editing in the prompt box

Settings > This device > Composer, or the Keyboard shortcuts guide, has three choices per device: **Follow Pi** (the default: on when the session's Pi edits with pi-vim, which says so through a `composer.editor` contribution), **On** and **Off**. It is not available on touch screens. The message box starts in Insert on every focus, so typing works at once; **Esc** switches to Normal (the mode shows under the box and the cursor becomes a block), and **Esc** again leaves the box. Enter still sends as set by "Send with Enter", and an open completion list still takes the first Esc.

- Counts prefix motions, operators and commands (`0` alone is a motion).
- Motions: `h l` (within the line), `j k` (keeping the column), `w b e W B E`, `0 ^ $`, `gg G` (`{count}G` goes to that line), `f F t T {char}`, `; ,`, `%`. Arrow keys act as `h j k l`.
- Operators `d c y` take any motion or text object; doubled (`dd cc yy`) they work on lines. `j k gg G` make an operator linewise. `cw` behaves like `ce`.
- Text objects: `iw aw iW aW`, quotes (`i" a" i' a' i\` a\``), brackets (`i( a( ib ab`, `i[ a[`, `i{ a{ iB aB`, `i< a<`).
- Commands: `i a I A o O`, `x X`, `D C Y`, `s S`, `r{char}`, `J`, `~`, `p P`, `u`, `Ctrl+r`, `.`, `v V`.
- Visual and Visual Line: motions extend; `o` swaps ends; `d x`, `c s`, `y`, `~`, `J` act on the selection; Esc returns to Normal.
- `.` repeats the last Normal-mode change, including the text typed in it; Visual changes are not repeatable.
- One unnamed register; it is separate from the system clipboard, so Cmd/Ctrl+C and V still use the clipboard.
- Unknown keys in Normal or Visual do nothing; they never type into the draft. Not supported: Ex commands (`:`), marks, macros, named registers and in-draft search.
