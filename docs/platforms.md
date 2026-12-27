# Platforms

PiFi runs on one web core. Desktop web, mobile web, the installed web app (PWA) and the iOS app are the same code and the same data; they differ in layout, in what the input device can do, and in what the host around the page offers. This page is the contract for telling those apart. [Native bridge](native-bridge.md) is the wire contract between the web app and a native app.

The primary phone target is the installed web app (PWA) with Web Push. The iOS app stays compatible with the same web core; it is not a second implementation, and it gets no push.

## Surfaces

| Surface | What it is | `data-platform` | `data-shell` | Layout |
|---|---|---|---|---|
| Desktop web | A browser on a computer | `web` | `browser` | A narrow rail with every destination, and panes at 768 px and wider |
| Mobile web | A browser tab on a phone | `web` | `browser` | The phone layout, under 768 px |
| PWA | The web app installed to the Home Screen; the primary phone surface | `web` | `pwa` | The same as the browser at that width; push notifications, and on iOS the edge swipe back |
| iOS app | A native SwiftUI app (`ios/`) that hosts the web app | `ios` | `native` | The app's own tab bar, navigation and lists; web pages under its bars |
| Android app | Designed for, not built | `android` | `native` | The bridge and `Screen` contracts are platform-neutral ([adding Android](#adding-android)) |

The layout follows the width of the page, not the surface: a narrow desktop window gets the phone layout, a tablet in a browser gets the wide one. A native app is the exception, because it draws the bars itself: its pages use one shell at every width.

`data-platform` and `data-shell` are on `<html>` before the first paint, set from the user agent (`index.html`, kept in step with `native.ts`). They are truthful: `web` in every browser, including Android browsers and Safari on iOS, and `ios` or `android` only inside an app, whose web views append `PiFiApp/<version> (<platform>)` to the user agent. There is no per-browser look: every phone browser and the PWA get the one PiFi phone look, and there is no setting for it.

## Three axes

Three questions decide how a page looks and behaves, and each has one answer. A component asks the question that matches what it is deciding, never a different one standing in for it.

### Space

Layout follows width: 1200 px and wider is desktop, 768 to 1199 is compact, below 768 is the phone layout. `useBreakpoint()` returns `desktop`, `compact` or `mobile`; in CSS the `phone:` variant is `width < 48rem` and `md:` is 768. The design tokens in `tokens.css` switch at the same 768 px: wide layouts keep the sizes, radii and layouts the app has always had; below it the type roles, radii, control heights and glass bars of the phone look apply. Components use the role utilities (`text-headline`, `rounded-card`, `h-control`, `px-screen`) and never test the platform.

A **phone on its side** is a touch screen turned to landscape whose short side is at most 540 px (`isPhoneOnItsSide`). It reads the screen, not the viewport, so an on-screen keyboard that shrinks the page, a short desktop window or a split screen never turns it on. It gets the compact layout with its height kept for content: `<html data-short>` and the `short:` variant, which headers, toolbars and the composer use to give their rows to the content ([the spec](spec.md#responsive-behavior)).

### Input

What a control offers follows the input device, not the width. `pointer-coarse:` and `pointer-fine:` (and `hover:`, which only applies where there is hover) decide target size and what is revealed on hover; `.tap` guarantees 44 by 44 px under a coarse pointer. A phone with a mouse and a desktop with a touch screen each get what their pointer can use. Never infer the input from the width or the platform.

### Platform

Only `packages/web/src/native/native.ts` knows the platform. It exports `platform()` (`web`, `ios`, `android`), `shell()` (`browser`, `pwa`, `native`), `postNative(message)` and `statusBar(theme)`. Everything else calls one of the small wrappers around it (`haptic`, `shareLink`) or `Screen`, so a call that has no native counterpart falls back to something sensible on the web.

What each surface gets:

| | Browser | PWA | iOS app |
|---|---|---|---|
| Navigation | Sessions / Projects / More tab bar and stack in the page | The same; on iOS a swipe from the left edge goes back | The app's tab bar and navigation stacks; swiping back is the system's |
| Page bars | Drawn by `Screen` | Drawn by `Screen` | Drawn by the app from what `Screen` declares |
| Haptics | `navigator.vibrate`; on iOS Safari a hidden switch control | The same | The system's feedback engine |
| Share | `navigator.share`, else the clipboard | The same | The system share sheet |
| On-screen keyboard | The shell follows `visualViewport` (`--pifi-vh`) while a keyboard covers the page | The same | The app resizes the web view |
| Theme | `theme-color` | The same | The app's bars follow the page's theme |
| Push notifications, passkeys | Yes | Yes | No ([what is not there](#what-is-not-there)) |

## The workspace across surfaces

Every surface presents the same workspace ([the contract](spec.md#the-workspace-contract)): one canvas set apart from the rail by a hairline on wide layouts, a conversation whose reading column follows its own width (a container query on `.pifi-conversation`, never the window's), and a sidebar for what you inspect, opened on intent from Changes or Tools. In it any number of views are open at once (`PanelList`); wide places it beside the conversation or an open document, compact shows it as a drawer, and a phone shows one view at a time as a page; the iOS app keeps its native stacks and shows the same pages under its bars. The layout decision is `projectWorkspace` (`features/code/workspace.ts`), a pure function of measured width, breakpoint, short viewport and maximize, so geometry never changes a stored preference.

## Shared primitives

Components in `packages/web/src/components/ui` adapt to the width themselves, so a feature uses one primitive and does not write a phone and a desktop version.

| Primitive | Wide (768 px and up) | Phone (under 768 px) |
|---|---|---|
| `Dialog` | A centered modal | A bottom sheet; `phone="center"` keeps it a centered alert (`ConfirmDialog` does) |
| `Sheet` | A bottom sheet | Edge to edge on the screen's bottom edge, with a grabber, rounded top corners and a centered title beside a close button; `fullHeight` fills the screen under the status bar |
| `Menu` | A dropdown beside its trigger | A bottom action sheet of grouped rows with Cancel; `presentation="dropdown"` keeps a dropdown |
| `Screen` | A page header (back, title, description, actions, primary action) over the page | A nav bar over a scroller, a large title on a tab's root, the primary action beside the tab bar |
| `List` | Today's bordered rows | Inset-grouped cards (`inset`) or a full-width list with hairlines (`plain`) |

Lists are quiet and flat at every width: rows parted by rules and whitespace, not tiles inside cards, one selected tint, and text with an icon for urgency. The Sessions list groups its rows under Needs you, Working and Recent. The composer at rest is an attach button, the text field and Send; while Pi works it adds the Steer or Queue choice and Stop.

The bottom bar has exactly Sessions, Projects and More, and shows only at those roots. The wide rail lists every destination, labeled, and has no More. On a phone More groups Activity & review, Automation and Manage. There is no per-device navigation order.

`Screen` is the one declaration of a page's title, subtitle, back, actions, primary action, search, subheader and bottom bar. In the iOS app it draws no bars and instead tells the app what it declares ([screens](#web-screens-and-their-bars)). Overlays in the app are the same as on a phone; they report when one is open so the app keeps its own bars inert.

## Parity

A capability exists on every surface that can physically support it. Surfaces differ in layout and affordance, not in what you can do: a feature that ships on one surface ships on the others in the same change, or its page says why a surface cannot have it. The native lists (Sessions, More) show the same data and offer the same actions as their web pages; they are projections of the web app's own stores through the bridge and hold no state of their own. Where a surface has a better native idiom (swipe actions, the share sheet), the idiom is a second route to the same action, not a different action.

## The native layer

The iOS app is a native SwiftUI shell on the web core, not a copy of it. It follows the model of the sibling swipe-sort app: the app draws what is worth drawing natively and everything else is the site's own page in a web view on the real origin.

- **Native.** The tab bar (Sessions, Projects and More, as the web app's layout declares them), navigation stacks, the Sessions list with its search, filters and swipe actions, the More list, and the welcome and pairing screens. The app also has an Attention list, which it draws only for a server whose tab bar includes Attention.
- **Web.** Every other screen is a PiFi page in a web view: a session's conversation, Projects, Activity, Tasks, Board, Queue, Automations, Time, Settings, New session. The app resizes the web view above the keyboard and does not reimplement the composer, the request dock or the transcript, which have attachments, slash commands, queueing and plugin actions that a second implementation would lose.

### The bridge page

`/native/bridge` is a hidden page the app keeps open on the origin. It runs the web app's own stores (`useSessionListModel`, `useInbox`, the navigation layout) and answers the app's calls with plain JSON: who is signed in, the tab bar, the session list and Attention list, and the actions on them. It pushes each view model when it changes. It holds no state and draws nothing. The calls, pushes and shapes are in [native-bridge.md](native-bridge.md).

### Web screens and their bars

A web screen is a PiFi page without its own bars. Its `Screen` reports a `Chrome` (title, subtitle, back, actions with their menus, primary action, whether the tab bar shows) and the app draws it: the navigation title and subtitle, trailing buttons and menus, a prominent button for the primary action, a back chevron when the page handles back itself, and the tab bar hidden for screens that ask. A tap on one of them calls back into the page (`window.pifiScreen`), so the logic stays in the web app. Actions that are not icon buttons (filter controls, toggles) stay in the page, in a row under the bars.

### Navigation and the route guard

Each web view is one screen. When a page navigates to another screen, `NativeRouteGuard` asks the app to push it (`open`) or to go back (`pop`) and leaves the page where it was; changes inside a screen (a query, a pane of the session, a settings section's own tabs) stay in the page. The same `screenChain` function that drives the phone's web navigation tells the app which tab and stack a path belongs to, so a link anywhere (a notification, a chip in a conversation) lands on the right stack.

### Modals

A web overlay dims only its web view. When one opens, the page sends `modal`; the app hides its tab bar (the page's sheet then reaches the screen's bottom edge) and dims its bars above the web view in the page's own overlay colour, so the two read as one dimmed screen. A tap on the dimmed bars calls `pifiScreen.dismiss()`, which closes the top overlay as Escape does. The bars stay inert until the last overlay closes.

### One look

The native screens draw the web's components, not system defaults: card rows, the web's status glyphs and project tiles, pill headings, chips. Their colours are the page's: with each `theme` message the page sends its palette (`theme.colors`, the `--pifi-*` tokens as `#rrggbbaa`), and the app keeps it across launches, so a native screen and the web screen beside it share their background, surfaces and text in every theme. A web screen ends at the tab bar when one shows and runs to the screen's edge when none does. WebKit's bar above the keyboard is removed; dragging the transcript down dismisses the keyboard.

### Pushing a web screen

The app keeps one web view warm on `/native/blank`, with the web app booted and the Sessions and Projects code preloaded. A pushed screen takes it and moves it to its path with `window.pifiGo(path)`, which the page adopts as its own screen without asking to push it, and a new one starts warming. The page reports its screen about 50 ms after the push. When none is ready (just after launch, or after iOS killed it), the screen loads cold.

### Pairing and sign-in

The app talks to one PiFi server at a time, and the person chooses it: nothing in the app names a deployment. On a new install it asks for the server: type the address PiFi is opened at in a browser (`pifi.example.com`; a scheme is optional, https is tried first and http first for an address on the local network), or scan or paste a pairing link (a QR code from `pifi pair`), which names its server and signs in at once. The app loads the server's `/native/bridge` page and takes the server once that page answers; a page that never does (not PiFi, or a PiFi older than the bridge page) is reported as not found. The choice is kept across launches, More shows it with Switch server, and leaving a server keeps its sign-in for the next time. A build can name a server to start on (`PIFI_HOST`, below), which the person can still leave.

Signed out of its server, the app shows a welcome screen: Sign in, which opens the server's `/sign-in` page in a sheet, where single sign-on leaves for Safari and comes back as in an installed web app; Scan pairing code; Paste pairing link; and Use a different server. A link opens its sign-in page on the chosen server when it names that host, or a parent or subdomain of it on the same port: a coordinator's links name its public URL, and its other web apps (dev, a preview) are subdomains that share its sign-in (`PIFI_SHARED_DOMAIN`). Any other link names another server, which the app connects to instead. All web views share one data store, so once the sheet signs in, the app asks again and shows the lists. The app enrolls as a `pwa` device ([auth.md](auth.md)).

### Haptics, share, theme

`haptic(kind)` (`select`, `impact`, `success`, `warning`) and `shareLink({ title, url })` call the app when there is one, else the browser. The page sends its resolved theme and palette whenever it applies one, and the app switches its own color scheme and colours to match.

### What is not there

- Push notifications. The app shows nothing when closed, and installing it from TestFlight does not bring alerts; notifications reach the installed web app and browsers ([notifications.md](notifications.md)).
- Passkeys in the app. They need an `apple-app-site-association` route on the coordinator.
- Universal links. A link opened on the phone opens in the browser, not the app.
- The App Store. PiFi Dev reaches TestFlight from `dev` ([native builds](#native-builds)); the Release app has no upload yet.
- A native composer, request dock or transcript.

## Apps and environments

`ios/Config/*.xcconfig` define three configurations. Dev and Release have their own bundle identifiers, so they install side by side.

| Configuration | App | Bundle identifier | Starts on | Icon |
|---|---|---|---|---|
| `Release` | PiFi | `com.spencerboucher.pifi` | The server the person chooses | `AppIcon` |
| `Dev` | PiFi Dev | `com.spencerboucher.pifi.dev` | The server the person chooses; the TestFlight build starts on the staging web app | `AppIconDev` |
| `Debug` | PiFi Dev | `com.spencerboucher.pifi.dev` | `http://127.0.0.1:7490`, the seeded demo | `AppIconDev` |

`Debug` is `Dev` starting on the seeded demo (`node site/capture/demo-stack.ts`), which must be reached as `127.0.0.1`, also its public URL, or its same-origin check refuses writes. Debug builds also accept `-pairLink <url>`.

`Shared.xcconfig` holds what every configuration shares: the team, iPhone only, iOS 26 as the minimum, `MARKETING_VERSION`, and `PIFI_HOST`, empty. A build with `PIFI_HOST` set starts on `https://<host>` instead of asking; the repository names no host. Set it for every local build in a git-ignored `ios/Config/Local.xcconfig`, which every configuration includes last:

```
PIFI_HOST = pifi.example.com
```

## Native builds

The app is `ios/PiFi.xcodeproj`: committed, with folder-synchronized groups, no dependencies, Swift 6 with main-actor isolation by default, iPhone only, portrait. It needs Xcode with the iOS 26 SDK or later. Biome ignores `ios/`.

**Fixtures.** The app launches on bundled JSON in the contract's shapes instead of the bridge page when given `-uiFixture`. With it: `-uiSignedOut` starts signed out, `-uiNoServer` with no server chosen, `-uiScreen sessions|attention|more` picks the tab, `-uiTheme light|dark` forces a color scheme. Web screens show a placeholder in fixture mode. Fixture mode needs no coordinator and caches nothing.

**UI tests.** `ios/PiFiUITests/ScreenshotTests` launches the app on fixtures and saves screenshots (Sessions in light, dark and at the largest text size, Attention, More, Welcome, and choosing and leaving a server). `.github/workflows/ios.yml` runs them on pull requests into `dev` that touch `ios/**` and uploads the screenshots as an artifact.

**`scripts/ios.sh`.**

```sh
scripts/ios.sh sim [Debug|Dev|Release] [app arguments...]   # the booted simulator; default Debug
scripts/ios.sh device [Dev|Release]                         # the first connected iPhone; default Dev
```

`sim` builds into `ios/build`, installs and launches; extra arguments go to the app (`PIFI_SIM=<udid>` picks another simulator). `device` builds with provisioning updates allowed, installs and launches with `devicectl`. Both use Xcode's developer directory when `xcode-select` points at the command line tools.

**Staging.** `dev` is the app's staging as it is the web app's: a push to `dev` that touches `ios/**` runs the `beta` lane (`ios/fastlane/Fastfile`) in the `ios` workflow, and PiFi Dev appears in TestFlight with the repository's version and the next build number; `gh workflow run ios.yml --ref dev` uploads by hand. Uploads run only in CI. The build starts on the host in the repository variable `IOS_DEV_HOST` (the staging web app), and asks for a server when the variable is unset. A web-only change needs no build: the app loads the web app from its server. Signing is fastlane match (`ios/fastlane/Matchfile`, the project's ios-release skill): the team's Apple Distribution certificate and the app's App Store profile are read from the private certificates repository, so no build creates a certificate. The secrets are `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `MATCH_PASSWORD` and `MATCH_GIT_PRIVATE_KEY`. The app record must exist in App Store Connect (PiFi Dev is `com.spencerboucher.pifi.dev`, whose Internal group gets every build); the Release app has neither a record nor a profile yet.

Against the real web core: start the demo with `node site/capture/demo-stack.ts` (it prints the URL and a device enrollment token), then `scripts/ios.sh sim Debug -pairLink "http://127.0.0.1:7490/sign-in#token=<token>"`. `ios/PiFiUITests/LiveTests` drives the same paths when the runner gets what they need, and skips them otherwise: `TEST_RUNNER_PIFI_LIVE_PAIR="<a fresh pairing link>"` signs in and opens Sessions, a session and its menu, Attention and Board; `TEST_RUNNER_PIFI_LIVE_SERVER=127.0.0.1:7490` chooses the server by its address on a new install; `TEST_RUNNER_PIFI_LIVE_SSO="<origin>/sign-in"` checks that single sign-on leaves for Safari.

## Adding Android

The contracts are written to be platform-neutral, so an Android app is a Compose app over the same web core:

- It loads the same `/native/bridge` page in a hidden `WebView` and calls `window.pifiBridge.call` with `evaluateJavascript`, and appends `PiFiApp/<version> (android)` to the user agent. The page then reports `data-platform="android"` and `data-shell="native"` with no web change.
- It draws a tab bar, stacks, Sessions and More natively from the bridge's view models, and every other screen as a web view under bars drawn from `Chrome`, as the iOS app does.
- The one web change is a second transport in `native.ts`: its handler looks only for `window.webkit.messageHandlers.pifi`, so an Android host needs an equivalent (a JavaScript interface) behind `postNative` with the same messages and replies.
- Its bars and lists follow Android's conventions, not iOS's. Only the app does: phone web in an Android browser keeps the one PiFi look, with no Material skin.
