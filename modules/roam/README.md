# PiFi session visibility

A Pi Roam plugin that lets PiFi show your Pi Roam sessions beside the Pi sessions PiFi runs: which are working, failed, unread, or waiting on you, read-only. Pi Roam stays the only authority for its sessions: PiFi never sends to them, answers their requests, marks them read or starts them. Opening one in PiFi opens it in Pi Roam.

## What it shares, and with whom

While a page of the machine's owner is open and connected, the plugin asks the server every 10 seconds for a snapshot of what that owner sees (as them, never as the server, so it lists only sessions the owner may read, and listing starts no session's worker). The snapshot holds, per session: its id, a one-line title, its status, its last activity and how many open requests the owner may answer wait on it. Never a prompt, a failure's detail, a path, a person, a request's content or a transcript. At most 200 sessions (those waiting on you first, then failures, then the most recent); a list cut short says so (`partial`), and when not every request could be read a session's count is unknown rather than zero.

It is written to `~/.local/state/pifi-feeds/roam.json`: a private folder (0700) of this user, a file (0600) written whole and renamed into place. No port, no token, no credential leaves the machine. This is a same-user boundary: any program of this user can read it, as it can read Pi Roam's own data.

With no owner page open, nothing refreshes and PiFi lets the data age out (35 seconds). It is not background monitoring.

## Turning it on

Nothing is exported until you opt in on both sides.

1. Install the plugin in your Pi (`pi-roam plugin install <this folder or its npm name>`), then mark this Pi as the one to export: a file `~/.local/state/pifi-feeds/roam.enabled`, mode 0600, whose one line is the Pi's data directory (`pi-roam paths` names it):

   ```sh
   mkdir -p -m 700 ~/.local/state/pifi-feeds
   pi-roam paths --json | jq -r .data > ~/.local/state/pifi-feeds/roam.enabled
   chmod 600 ~/.local/state/pifi-feeds/roam.enabled
   ```

2. On the same machine, tell PiFi's host agent to forward it: `session-feed.json` in the host's state directory (beside `host.db`), naming the enrollment it is for and where a session opens:

   ```json
   {
     "hostId": "hst_…",
     "coordinatorUrl": "https://pifi.example.com",
     "sourceId": "roam",
     "label": "Pi Roam",
     "origin": null,
     "arrivalPrefix": "/at/w/"
   }
   ```

   `origin` is the HTTPS address your other devices reach this Pi at, or `null` when it is only on this machine (the Mac app): PiFi then shows where to open it instead of a link. The host reads it at start; restart the host agent after a change.

## Turning it off

Remove `roam.enabled` (export stops at the next refresh and PiFi clears the rows within 35 seconds), remove `session-feed.json` and restart the host agent, or switch the plugin off in Pi Roam. PiFi keeps working without any of them; nothing in PiFi's database refers to these rows.

## Status

| PiFi shows | When |
|---|---|
| failed | the session's run failed |
| working | a conversation works |
| stopped | the session was stopped |
| unread | an answer came after your read mark |
| idle | otherwise |

Waiting is separate: busy is never "waiting on you"; only an open request you may answer is.

## Checking it

`bash check.sh` copies this folder and the installed Pi Roam's packages into a temporary folder with its own HOME, runs `pi-roam plugin check`, the server tests and the page tests there, and changes neither the installation nor this checkout.
