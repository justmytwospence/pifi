#!/bin/sh
# Runs `pifi tmux ...` (and `pifi tui ...` for a view) for the tmux session this process belongs
# to. A tmux session is
# paired with a PiFi coordinator by ~/.config/pifi-tmux/<tmux session>.env:
#   PIFI_CLI            how to run pifi (default: pifi on PATH)
#   PIFI_CLIENT_CONFIG  client.json written by `pifi login` (default: the usual one)
#   PIFI_VIEW           deprecated: the scope it mirrored before 0.20, recorded once as its
#                             binding when none is recorded yet
# The file is optional. The daemon runs in every tmux session where pifi is signed in and
# mirrors what the coordinator records for it (`pifi clients bind`): nothing until then.
set -eu
PIFI_TMUX_ROOT=$(cd "$(dirname "$0")" && pwd)
export PIFI_TMUX_ROOT

if [ -n "${PIFI_TMUX_SESSION:-}" ]; then
  name=$PIFI_TMUX_SESSION
elif [ -n "${TMUX:-}" ]; then
  name=$(tmux display-message -p '#S' 2>/dev/null || echo pifi)
else
  name=pifi
fi
PIFI_TMUX_SESSION=$name
export PIFI_TMUX_SESSION

ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/pifi-tmux/$name.env"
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
# Unquoted on purpose: PIFI_CLI may be "node /path/to/main.js".
if [ "${1:-}" = "tui" ]; then
  shift
  # shellcheck disable=SC2086
  exec ${PIFI_CLI:-pifi} tui "$@"
fi
# shellcheck disable=SC2086
exec ${PIFI_CLI:-pifi} tmux "$@"
