# The native bridge

The contract between the web app and a native app that hosts it (the iOS app in `ios/`; [platforms.md](platforms.md#the-native-layer) says what the apps do with it). Both sides implement exactly this; the web side is `packages/web/src/native/` plus `components/ui/nativeScreen.ts`, the iOS side `ios/PiFi/Bridge/`. A change to what the bridge page or `Screen` sends updates this page and `ios/PiFi/Bridge/Models.swift` in the same commit.

## Transport

The app runs web views on the coordinator's own origin and appends `PiFiApp/<version> (<platform>)` to their user agent (`Mobile/15E148 PiFiApp/0.46.1 (ios)`). The page reads it before first paint and sets `data-platform` and `data-shell="native"`; nothing else tells it it is in an app. All web views share one data store, so cookies, `localStorage` and IndexedDB are shared; each web view is its own page with its own sync connection.

There are two kinds of web view:

- **The bridge page**, `/native/bridge`, loaded once into a hidden 1 by 1 point web view that stays in the app's window so the system does not suspend it. It renders nothing: it runs the web app's own stores and answers the app's calls. It is outside the sign-in gate and reports a signed-out state itself.
- **A screen**, one per web screen the app shows (a pushed screen, a tab root that is not native, a sheet). It is the page for the path, drawn without its own bars (`EmbedShell`: no rail, tab bar or nav bar) under the app's bars.

**App to page.** The app calls `window.pifiBridge.call(name, args)` on the bridge page with `callAsyncJavaScript` and awaits the result. `args` is a JSON object (`{}` when there are none). The app does not call before the page has sent `ready`.

**Page to app.** Pages post to `window.webkit.messageHandlers.pifi`, a `WKScriptMessageHandlerWithReply`; every message is `{ type, ... }` and expects a reply. The reply is `null` unless a message below says otherwise. A page treats a missing handler as "no app" and falls back to what the web does (`postNative` answers `missing`); a handler that rejects makes the call a no-op (`error`). Every call is defensive: an app without the handler, or one that rejects, never breaks the page.

**Ready.** Once `window.pifiBridge` exists, the bridge page sends `{ type: "ready", version: 1 }` (`BRIDGE_VERSION`). The app waits up to 20 seconds for it, then shows its unreachable screen with Try Again.

**Screens call back** into a visible screen with `window.pifiScreen` (see [Screens](#screens)).

## Errors

A failed call throws an `Error` whose `name` and `code` are the same string, one of:

| Code | When |
|---|---|
| `unknown_call` | The call name is not in the table below. |
| `bad_request` | An argument is missing, of the wrong type or not an allowed value. |
| `offline` | `me` found the coordinator unreachable, or a failure happened while the device reports it is offline. |
| `unauthorized` | The coordinator answered 401. |
| the server's error code | The coordinator refused the request with an error code of its own. |
| `failed` | Anything else. |

## Calls

| Call | Args | Result |
|---|---|---|
| `me` | `{}` | `Me`, or `null` when signed out. Runs `checkAuth()`; `offline` when it ends in an error. |
| `nav` | `{ includeExternal? }` | `Nav`; starts pushing `nav`. |
| `route` | `{ path }` | `Route` for the path: its tab and the stack from that tab's root down to it. The last screen keeps the query and fragment (a tab root with one, such as an Attention item, is pushed on that root); a page outside every tab's stack opens under More. |
| `sessions` | `{ includeExternal? }` | `SessionList`; starts pushing `sessions`. |
| `setSessionList` | `{ filter?, query?, groupBy?, sort?, needsInputFirst?, showSubagents?, scopeId?: string \| null }` | `null`. Sets the given fields of the Sessions list's preferences; the others keep their value. `filter`, `groupBy` and `sort` must be values the last `SessionList` offered (`filters`, `groupings`, `sorts`); an unknown one is `bad_request`. `scopeId: null` selects all sessions. |
| `sessionAction` | `{ id, action: "stop" \| "archive" \| "unarchive" \| "clear" \| "rename", title? }` | `null`. `stop` clears the session's queue and stops it, `clear` clears its needs-input mark; `rename` needs a non-empty `title`. |
| `attention` | `{ includeExternal? }` | `AttentionList`; starts pushing `attention`. |
| `setAttentionShow` | `{ show: "open" \| "dismissed" \| "history" }` | `null`. |
| `attentionAction` | `{ key, action: "dismiss" \| "clear" }` | `null`. `key` is an item row's key; a batch row is `bad_request`. `dismiss` acknowledges the item, `clear` dismisses it. |

**Other runtimes' sessions** (session feeds, [modules](modules.md#what-another-project-can-write-today)) reach only an app that asks for them: `includeExternal: true` on any of `nav`, `sessions` or `attention`, remembered for every later answer and push of that bridge page. Then `SessionList.external` and `AttentionList.external` list them as `ExternalRow { key, title, meta, status, path }` (Attention: those waiting on you or failed, Open only), the Sessions filter counts and `AttentionList.openCount` include them, and `externalCount` on `Nav` and `AttentionList` says how much of the Attention badge and the Open count they are, so the app can keep the managed numbers alone on disk. `path` is PiFi's own page for the session (`/code/external/<host>/<source>/<id>`), which the app pushes like any web screen; that page links out to the session's runtime, which the app opens outside its web view. These rows take no `sessionAction` or `attentionAction`. Without the flag (an older app) nothing changes: no `external`, no `externalCount`, managed-only counts. An older web app ignores the flag, and the app shows what it gets.

`setSessionList` and `setAttentionShow` change the same per-device preferences the web app's list and Attention page use, so the app and the web pages stay in step.

## Pushes

The bridge page posts these to the app whenever the JSON of the view model changes:

| Message | Body | When |
|---|---|---|
| `{ type: "me", me }` | `me` is `Me` or `null` | Whenever the account changes, once sign-in has been checked. Not gated on a call. |
| `{ type: "nav", nav }` | `Nav` | After the first `nav` call. |
| `{ type: "sessions", list }` | `SessionList` | After the first `sessions` call. |
| `{ type: "attention", list }` | `AttentionList` | After the first `attention` call. |

The answer to a call counts as sent: a push repeats only a later change.

## Messages from pages

Any page (the bridge page and every screen) may send:

| Message | Reply | Meaning |
|---|---|---|
| `{ type: "haptic", kind }` | `null` | Play feedback. `kind` is `"select"`, `"impact"`, `"success"` or `"warning"`. |
| `{ type: "share", title?, url }` | `"shared"` or `"cancelled"` | Show the system share sheet for `url`. A bad `url` rejects. |
| `{ type: "theme", theme, colors? }` | `null` | `"light"` or `"dark"`: the page's resolved theme, sent whenever it is applied. `colors` is the palette for that scheme, one `#rrggbbaa` per token (`bg`, `surface`, `surface-2`, `surface-3`, `border`, `border-strong`, `text`, `muted`, `subtle`, `accent`, `accent-fg`, `accent-soft`, `success`, `success-soft`, `warning`, `warning-soft`, `danger`, `danger-soft`, `info`, `info-soft`, `overlay`; [palette.ts](../packages/web/src/native/palette.ts)), omitted when the page cannot read it. The app matches its bars and draws its native screens in it. |
| `{ type: "warm" }` | `null` | Sent once by a page that booted on `/native/blank`: it is ready to be given a screen with `window.pifiGo`. |

A visible screen (not the bridge page) may also send:

| Message | Meaning |
|---|---|
| `{ type: "screen", chrome }` | What the top `Screen` of the page declares changed. `chrome` is `Chrome`. Sent when the page's first `Screen` mounts and again whenever the JSON of its declaration differs from the last one sent. |
| `{ type: "open", path }` | The page navigated to another screen: push it. `path` is the pathname, query and fragment. |
| `{ type: "pop" }` | The page navigated to the screen beneath it: go back (in a sheet, dismiss it). |
| `{ type: "modal", open }` | A modal overlay (dialog, sheet, drawer, menu) opened (`true`, on the first) or the last one closed (`false`). The app keeps its own bars inert while one is up, because a web overlay dims only its web view. |

When the app replies to `open` or `pop` (the reply is not `missing`), the page undoes the navigation and stays where it was: `navigate(-1)` when it was a push, otherwise a replace back to the last allowed location. `open` and `pop` come from `NativeRouteGuard`, which decides from the screen chain ([`screenChain`](../packages/web/src/app/stack/screens.ts) maps a pathname to its tab and the stack of screens under it). It remembers the chain of the first location of the web view as its own screen, then, on each later location:

| The next location's chain | Decision |
|---|---|
| ends in the same screen | allow: the page changes in place (a query, a pane, a tab inside the screen) |
| ends in the screen under this one | `pop` |
| anything else | `open` with the location |

A page inside a sheet that sends `pop` dismisses the sheet; one in a stack removes its own screen.

`window.pifiGo(path)` moves a page to `path` and makes that its screen: the guard adopts the new location as its first one and sends neither `open` nor `pop`. The app calls it on a warm web view (`/native/blank`) when it pushes a screen.

## Screens

The app calls back into a visible screen with `window.pifiScreen`, which dispatches to the `Screen` that is on top in that page (a nested `Screen` takes over while it is mounted and hands back when it unmounts):

| Call | Does |
|---|---|
| `action(id)` | The action's `onPress`. |
| `menuItem(actionId, itemId)` | The `onSelect` of that item of the action's menu. |
| `primary()` | The primary action's `onPress`. |
| `primaryItem(itemId)` | The `onSelect` of that item of the primary action's menu. |
| `back()` | The screen's `onBack`. |
| `dismiss()` | Closes the top overlay, as Escape does (the app's dimmed bars were tapped). |

A `Screen` in the app draws no nav bar, back control or tab bar. It draws, in order: the search field row when it is searching, a row of the actions that are page controls (`node`), its `subheader`, its body, its `bottomBar`. Everything else is in `Chrome`: an action with `node` is not reported; a back that is a link (`to`) is not reported either (the app draws its own back and the route guard turns the navigation into `pop`); a back with `onBack` is reported and the app calls `back()`.

Three pages differ in the app. A pane change inside a session replaces the history entry instead of adding one, so the app's back leaves the session. `/code?launch=new` renders New session as a page whose close sends `pop`. `/attention?item=<key>` or `?batch=<key>` renders only that item, as a screen titled "Attention item".

## Session navigation

The bar contains `code` and `projects`, with More supplied by the shell. The open string destination ID `projects` uses WebScreenView for the index, repository and worktree. A session row's path includes the exact pending interaction when one exists; preserve the query when opening a row. Home order is fixed. The v1 choice arrays contain only the current grouping and sort so that older apps cannot request a different ordering. New shells hide these pickers when there is only one choice. Archive search and subagent visibility still work.

## Shapes

```ts
type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";
type Status = { label: string; tone: Tone; glyph: string | null; spin: boolean };
type Me = { deviceId: string; deviceName: string; admin: boolean; origin: string };
type Dest = { id: string; path: string; label: string; description: string; badge: { count: number; tone: "danger" | "info" } | null };
type Nav = { bar: Dest[]; more: Dest[] };
type Route = { tab: string; chain: { key: string; path: string }[] };
type SessionRow = { id: string; path: string; title: string; meta: string; projectName: string | null; status: Status; preview: string | null; previewTone: "warning" | "muted"; time: string; pills: { text: string; tone: string | null }[]; depth: 0 | 1; archived: boolean; busy: boolean; readOnly: boolean; canClear: boolean };
type SessionSection = { key: string; label: string; tone: Tone | null; status: Status | null; rows: SessionRow[] };
type Choice = { value: string; label: string };
type SessionList = {
  ready: boolean; canStart: boolean; startHint: string | null;
  scope: { id: string; name: string } | null; scopes: { id: string; name: string }[];
  filter: string; filters: { value: string; label: string; count: number | null }[];
  query: string; groupBy: string; groupings: Choice[]; sort: string; sorts: Choice[];
  needsInputFirst: boolean; showSubagents: boolean;
  sections: SessionSection[];           // groupBy "none": one section with key "all" and label ""
  emptyTitle: string | null;            // set when there are no rows
};
type AttentionRow = { key: string; kind: "item" | "batch"; title: string; meta: string; time: string; status: Status; sessionPath: string | null; detailPath: string; canDismiss: boolean; canClear: boolean };
type AttentionList = { show: string; openCount: number; dismissedCount: number; groups: { key: string; label: string; tone: Tone | null; rows: AttentionRow[] }[] };
type ChromeMenuItem = { id: string; label: string; danger: boolean; disabled: boolean; checked: boolean | null; hint: string | null } | { separator: true } | { heading: string };
type ChromeAction = { id: string; label: string; symbol: string | null; badge: boolean | number; disabled: boolean; menu: ChromeMenuItem[] | null };
type Chrome = { title: string; subtitle: string | null; back: { label: string } | null; actions: ChromeAction[]; primary: Omit<ChromeAction, "id" | "badge"> | null; tabBar: "auto" | "hidden" };
```

Notes on the shapes:

- `Me.origin` is the coordinator's public URL.
- `Nav` lists the destinations in navigation order: `bar` is what the tab bar shows, `more` the rest. `Dest.id` is the destination id (`code`, `projects`, `attention`, `board`, `automations`, `tasks`, `queue`, `time`, `settings`). `Dest.badge` carries the attention count (tone `danger`) or the Sessions count (tone `danger` or `info`) when there is one.
- `Route.tab` is `chain[0].key`: a destination id from `Nav.bar`, or `"more"` for a destination under More and for a path outside every stack rule. `chain[0]` is the tab's root and the rest are the screens pushed on it. A key is stable across answers (`session:<id>`, `task:<id>`, `settings:hosts`, ...).
- A `SessionSection` has a `tone` and a `status` (its heading's pill) only when the list is grouped by status. An `AttentionList` has only the groups that have rows, in display order (Needs input, Failed, Plans, Ready for review, then the rest).
- `SessionRow.path` is `/code/<id>`, with `?interaction=<id>` for a waiting request; `AttentionRow.detailPath` is `/attention?item=<key>` or `/attention?batch=<key>`, which the app pushes as a web screen.
- `Chrome.title` is the screen's plain-text title (`titleText`, else its title when that is a string); `symbol` is an SF Symbol name, or `null` when the action has only a label; `badge` is a dot (`true`) or a count; `checked` is `null` for an item that is not a toggle. `primary` is the screen's primary action. `tabBar: "hidden"` asks the app to hide its tab bar for the screen (a task, an automation editor, a session).
