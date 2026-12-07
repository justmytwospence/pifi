# Notifications

A notification means a session is waiting on you. There is at most one per session, it updates in place as the session moves on, and it clears when nothing is waiting. [Attention](model.md) stays the source of truth: the Attention page, the nav badge and the app icon badge are drawn from the same facts as the notifications.

## What notifies

| Kind | When | Text |
|---|---|---|
| Needs input | a question, or a dialog only the terminal can answer | `Needs input: <the question>` |
| Failed | a task failed, a host went away, or a session ended in an error | `Failed: <why>` |
| Ready for review | a task run finished into Review | `Ready for review: <first line of the last reply>` |
| Finished | a session that is not a task finished a turn you have not read | `Finished: <first line of the last reply>` |
| Cache expiring | an opted-in session's prompt cache is about to lapse | `Prompt cache expires in N min…` |

A session with several waits shows the most urgent (the order above). Task sessions notify through their task, so an automation does not buzz you on every run. Titles read `Project · session`, and the app icon badge counts waiting sessions.

## Where they go

- **Computers** (desktop browsers and installed desktop apps) always receive them.
- **Phones and tablets** receive them only once no computer has seen your input for the **away time**: Settings › Notifications › "Notify phones and tablets after" (default 5 minutes, shared by your devices).
- Input on a computer means the web app's own keyboard, pointer and touch, and on a Mac the host agent's system-wide input idle time, so working in herdr, an editor or any other app counts. Other systems fall back to the web app's input.
- A held notification is sent when presence changes: when you step away, or when you stop watching the session.
- Nothing new is sent for a session you are watching (open in a visible tab or focused in herdr or tmux, with input within the away time).
- Once you have seen a session on any device (watching it, with input after the wait began), its notification clears on every device, even if the wait itself (a question, a review) is still open, and it is not sent again until a new wait replaces it. The Attention page and the badges still count it.

Each device reports whether it is a phone or a desktop (from its user agent) every time it connects, so an Android browser tab is treated as a phone and an installed desktop app as a computer.

## Platforms

| Platform | Needs the installed app? | Notes |
|---|---|---|
| Desktop Chrome, Edge, Firefox, Safari | No | Over HTTPS |
| Android Chrome | No | The status-bar icon is a monochrome badge |
| iPhone and iPad (16.4 or later) | **Yes**, the Home Screen app | See [iOS Home Screen push](deployment.md#ios-home-screen-push) |

Quiet hours and hidden previews are the operating system's: use Focus or Do Not Disturb and the system's notification preview setting.

## Best effort

Delivery, replacement and clearing depend on each platform. On iOS a clear cannot be silent, so a notification that ends while the app is closed turns into a quiet "Resolved" (or "Seen") note that the app removes when it next opens. Pushes queued for an offline device collapse into the newest one per session.
