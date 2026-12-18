#!/bin/sh
# Runs `pifi herdr ...` (and `pifi tui ...` for a view) for the herdr session this process belongs
# to. A herdr session is
# paired with a PiFi coordinator by ~/.config/pifi-herdr/<herdr session>.env:
#   PIFI_CLI            how to run pifi (default: pifi on PATH),
#                             e.g. "node $HOME/Projects/pifi/packages/cli/dist/main.js"
#   PIFI_CLIENT_CONFIG  client.json written by `pifi login` (default: the usual one)
#   PIFI_VIEW           deprecated: the scope it mirrored before 0.20, recorded once as its
#                             binding when none is recorded yet
# The file is optional. The daemon runs in every herdr session where pifi is signed in and
# mirrors what the coordinator records for it (`pifi clients bind`): nothing until then.
set -eu
PIFI_HERDR_ROOT=$(cd "$(dirname "$0")" && pwd)
export PIFI_HERDR_ROOT

case "${HERDR_SOCKET_PATH:-}" in
*/sessions/*/herdr.sock)
  name=${HERDR_SOCKET_PATH%/herdr.sock}
  name=${name##*/}
  ;;
*) name=${HERDR_SESSION:-default} ;;
esac
PIFI_HERDR_SESSION=$name
export PIFI_HERDR_SESSION

ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/pifi-herdr/$name.env"
# The env file is optional: it only says how pifi runs and which client.json it uses.
if [ -f "$ENV_FILE" ]; then
# shellcheck disable=SC1090
  . "$ENV_FILE"
fi
if [ -n "${PIFI_CLIENT_CONFIG:-}" ]; then
  export PIFI_CLIENT_CONFIG
fi
if [ -n "${PIFI_VIEW:-}" ]; then
  export PIFI_VIEW
fi
# `daemon --ensure` runs on frequent herdr events (see herdr-plugin.toml): answer from the pid file
# without starting node when the daemon is already up.
if [ "${1:-}" = "daemon" ] && [ "${2:-}" = "--ensure" ]; then
  pid_file="${XDG_STATE_HOME:-$HOME/.local/state}/pifi-herdr/$name/daemon.pid"
  if [ -f "$pid_file" ] && kill -0 "$(cat "$pid_file")" 2>/dev/null; then
    exit 0
  fi
fi
# The `new` action runs outside any pane: it opens a tab and runs the picker there.
if [ "${1:-}" = "new-here" ]; then
  shift
  set -- new --here "$@"
fi
# Unquoted on purpose: PIFI_CLI may be "node /path/to/main.js".
if [ "${1:-}" = "tui" ]; then
  shift
  # shellcheck disable=SC2086
  exec ${PIFI_CLI:-pifi} tui "$@"
fi
# shellcheck disable=SC2086
exec ${PIFI_CLI:-pifi} herdr "$@"
