#!/bin/sh
# Runs `pifi clients ... --kind zellij` (and `pifi tui ...` for a view) for the Zellij session this
# process belongs to. A Zellij session is paired with a PiFi coordinator by
# ~/.config/pifi-zellij/<zellij session>.env:
#   PIFI_CLI            how to run pifi (default: pifi on PATH)
#   PIFI_CLIENT_CONFIG  client.json written by `pifi login` (default: the usual one)
# The file is optional. The daemon mirrors what the coordinator records for this session
# (`pifi clients bind zellij:<session> ...`): nothing until then.
set -eu
PIFI_ZELLIJ_ROOT=$(cd "$(dirname "$0")" && pwd)
export PIFI_ZELLIJ_ROOT

if [ -n "${PIFI_ZELLIJ_SESSION:-}" ]; then
  name=$PIFI_ZELLIJ_SESSION
elif [ -n "${ZELLIJ_SESSION_NAME:-}" ]; then
  name=$ZELLIJ_SESSION_NAME
else
  name=pifi
fi
PIFI_ZELLIJ_SESSION=$name
export PIFI_ZELLIJ_SESSION

ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/pifi-zellij/$name.env"
# The env file is optional: it only says how pifi runs and which client.json it uses.
if [ -f "$ENV_FILE" ]; then
# shellcheck disable=SC1090
  . "$ENV_FILE"
fi
if [ -n "${PIFI_CLIENT_CONFIG:-}" ]; then
  export PIFI_CLIENT_CONFIG
fi
# `daemon --ensure` runs from every new shell: answer from the daemon's lock without starting node
# when the daemon is already up.
if [ "${1:-}" = "daemon" ] && [ "${2:-}" = "--ensure" ]; then
  lock="${XDG_STATE_HOME:-$HOME/.local/state}/pifi-zellij/$name/daemon.lock"
  if [ -f "$lock" ] && kill -0 "$(cat "$lock")" 2>/dev/null; then
    exit 0
  fi
fi
# Unquoted on purpose: PIFI_CLI may be "node /path/to/main.js".
if [ "${1:-}" = "tui" ]; then
  shift
  # shellcheck disable=SC2086
  exec ${PIFI_CLI:-pifi} tui "$@"
fi
# `client` (not `clients`), so an older pifi on PATH runs it too.
# shellcheck disable=SC2086
exec ${PIFI_CLI:-pifi} client "$@" --kind zellij
