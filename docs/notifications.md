# Notifications

A notification means a session is waiting on you. There is at most one per session, it updates in place as the session moves on, and it goes away when nothing is waiting. The coordinator's attention record stays the source of truth: Needs you on Sessions, the Activity page, the nav badge and the app icon badge are drawn from the same facts as the notifications, never from what a device's notification tray holds.

## Set up this device

More has one **Notifications** entry that shows what is true for this device now:

| State | Meaning, and what to do |
|---|---|
| Install on Home Screen | iPhone and iPad get push only in the installed web app. Add PiFi to the Home Screen and open it from that icon ([iOS Home Screen push](deployment.md#ios-home-screen-push)) |
| Enable notifications | Tap to subscribe. PiFi never asks for permission on its own when it starts |
| Blocked in system settings | Allow notifications for the site or the installed app in the system or browser settings |
| Reconnect notifications | Permission is granted and the subscription has to be registered again |
| On | This device is subscribed |

Setup explains the away delay, offers a test notification and shows which device is subscribed. A granted subscription is checked again when the app returns to the foreground and after it recovers, without registering a second one. A test or push that was accepted for delivery has not necessarily been seen: look at the device. The iOS app gets no push ([platforms](platforms.md#what-is-not-there)).

## Opening a notification

A tap goes to **the exact request**, not a session list: the command or question, its scope and its choices.

- It works from a cold start, in an app that is already open, and after signing in first. Only links to PiFi's own paths are opened.
- If that request was already answered, in the terminal or on another device, you see its outcome (**This request is no longer waiting**) and a **View current request** action when another is waiting. PiFi never selects the next approval for you.
- A question that is still waiting stays actionable after you have opened it.
- Opening one session of a family does not mark the others read.

## What notifies

| Kind | When | Text |
|---|---|---|
| Needs input | a question, or a dialog only the terminal can answer | `Needs input: <the question>` |
| Failed | a task failed, a host went away, or a session ended in an error | `Failed: <why>` |
| Ready for review | a task run finished into Review | `Ready for review: <first line of the last reply>` |
| Finished | a session that is not a task finished a turn you have not read | `Finished: <first line of the last reply>` |
| Cache expiring | an opted-in session's prompt cache is about to lapse | `Prompt cache expires in N min…` |

A notification for a session that another session started ends with `Started by <that session>`, and on the Activity page its item reads `for <that session>`, or `blocking <that session>` (listed first) when the starter is waiting on its reply.

### Families of sessions

Sessions that start one another form a family: a root session, the sessions it started with `pifi_start_session`, and the sessions those started. When several of them wait on you, the notifications collapse into one instead of stacking up.

- The coordinator walks `startedBy` up from a session (a few levels) to the first ancestor with no session starter, the family root. Every push for a session in a family (the root too, once it has started one) carries two optional fields: `group`, the root's session id, and `groupTitle`, the root's notification title. They are absent for any other session. Delivery tracking is unchanged: the `tag` (`session-<id>`), the Web Push Topic and the delivery rows stay per session, so replacement, clearing, seen-everywhere and badge counts work as above. A session that joins or leaves a family while its notification shows (a root starting its first session, a family whose started sessions are all closed) is sent again quietly, with or without `group`, and the worker moves it into or out of the collapsed notification without touching the other members.
- The service worker keeps a family as one notification. The first member shows as itself. When another arrives, they collapse: the title is the root session's, the body reads `3 sessions · 5 updates` over the newest member's `Project · session: text`, and the notification takes the newest member's tag and URL (the newest that still needs you, while any does), so a tap opens the newest session. The tap takes only that session out: the others come back at once, quietly, as the family's notification (or as themselves when one is left). The members are kept in the notification's data, and the ones it replaced are closed. A collapse that is not new input (a quiet update) does not alert. The worker handles pushes one at a time, so pushes that arrive together (one reconcile showing several members, or a burst delivered when a phone comes back online) still end up as one notification.
- A member that no longer needs you leaves the collapsed notification when a window is open (or the app closes it); with no window open it stays in it, quietly, as that session's name and last words, like any other ended notification, and the app clears it when it next opens. When one member is left, it is shown as itself again. A member shown as itself that settles quietly keeps its family, so the next member to need you collapses with it.
- Workers from before this ignore `group` and show one notification per session. Safari's Declarative Web Push still carries the per-session notification, so a family there is collapsed once the worker runs.

A session with several waits shows the most urgent (the order above). Task sessions notify through their task, so an automation does not buzz you on every run. Titles read `Project · session`, and the app icon badge counts the sessions that need a look: waiting on you (needs input or failed) plus finished or ready for review and unread. Running sessions are never in it, so any number on the icon means something to open. The Sessions item in the app splits it into a waiting count and a finished count, since an icon can show only one number.

## Where they go

- **Computers** (desktop browsers and installed desktop apps) always receive them.
- **Phones and tablets** receive them only once no computer has seen your input for the **away time**: Settings › Notifications › "Notify phones and tablets after" (default 5 minutes, shared by your devices).
- Input on a computer means the web app's own keyboard, pointer and touch, and on a Mac the host agent's system-wide input idle time, so working in herdr, an editor or any other app counts. Other systems fall back to the web app's input.
- A held notification is sent when presence changes: when you step away, or when you stop watching the session.
- Nothing new is sent for a session you are watching (open in a visible tab or focused in a terminal client such as herdr or tmux, with input within the away time).
- **In the app, nothing pops up.** A device whose PiFi window is visible and focused (the installed app open on a phone, the focused tab on a computer) gets no notification at all: the app shows a short toast instead ("Shop · Retry declined card: Needs input: ...", with Open), and not for the session already on screen. The Activity and Sessions badges count it either way. A computer's window that is visible but not focused still gets notifications.
- Once you have seen a session on any device (watching it, with input after the wait began), its notification clears on every device, even if the wait itself (a question, a review) is still open, and it is not sent again until a new wait replaces it. Sessions, Activity and the badges still show it.

Each device reports whether it is a phone or a desktop (from its user agent) every time it connects, so an Android browser tab is treated as a phone and an installed desktop app as a computer.

## Platforms

| Platform | Needs the installed app? | Notes |
|---|---|---|
| Desktop Chrome, Edge, Firefox, Safari | No | Over HTTPS |
| Android Chrome | No | The status-bar icon is a monochrome badge |
| iPhone and iPad (16.4 or later) | **Yes**, the Home Screen app | See [iOS Home Screen push](deployment.md#ios-home-screen-push) |

Quiet hours and hidden previews are the operating system's: use Focus or Do Not Disturb and the system's notification preview setting.

## When a notification no longer needs you

When the wait ends, or you see the session elsewhere, its notification goes away without a sound:

- **On a device where PiFi is running** (a tab, even in the background, or the open app), the app closes it directly, with no push.
- **Elsewhere** (a phone whose app is asleep) a push is needed, and every push must show something: iOS revokes a subscription after a few pushes that show nothing, and other browsers show their own "updated in the background" note. So the notification stays, silently replaced in place by the session's name and the last thing it said, and the app removes it when it next opens. It never alerts again and never reads "Seen" or "Resolved".

A phone's app is frozen once it leaves the screen, so it only counts as running while it holds a foreground lease; otherwise its notifications are cleared by push.

## Keeping the icon number right

While the app is closed the icon changes only with a push, and a push must show a notification. So:

- Each pushed number carries a revision (the coordinator's clock); the app and its worker keep the newest they wrote and ignore older ones that arrive late.
- The open app sets the number from live state only, and again each time it returns to the screen.
- When a sleeping phone's number has been wrong for 30 seconds (not merely because a notification is held until you step away), a quiet push re-shows its newest notification with the right number, or one summary, "2 waiting on you · 3 finished", when it has none. The app removes the summary when it next opens.
- Safari web apps also get Declarative Web Push, which carries the notification and number itself, so they land even when the service worker does not run.

Delivery and replacement depend on each platform. Pushes queued for an offline device collapse into the newest one per session.
