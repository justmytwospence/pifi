#!/bin/sh
# Runs `pifi client ... --kind zellij` (and `pifi tui ...` for a view) for the Zellij session this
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
# Unquoted on purpose: PIFI_CLI may be "node /path/to/main.js".
if [ "${1:-}" = "tui" ]; then
  shift
  # shellcheck disable=SC2086
  exec ${PIFI_CLI:-pifi} tui "$@"
fi
# shellcheck disable=SC2086
exec ${PIFI_CLI:-pifi} client "$@" --kind zellij
