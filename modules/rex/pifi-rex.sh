#!/bin/sh
# Runs `pifi clients ... --kind rex` (and `pifi tui ...` for a view) for the Rex session this
# process belongs to. A Rex session is paired with a PiFi coordinator by
# ~/.config/pifi-rex/<session>.env, where <session> is the session's label with whitespace, `@`
# and `/` replaced by `-`:
#   PIFI_CLI            how to run pifi (default: pifi on PATH)
#   PIFI_CLIENT_CONFIG  client.json written by `pifi login` (default: the usual one)
# The file is optional. The daemon mirrors what the coordinator records for this session
# (`pifi clients bind rex:<session> ...`): nothing until then.
set -eu
PIFI_REX_ROOT=$(cd "$(dirname "$0")" && pwd)
export PIFI_REX_ROOT

name=${PIFI_REX_SESSION:-}
if [ -z "$name" ] && [ -n "${REX_SESSION:-}" ]; then
  # The session's own label (the first, top-level one), never starting a Rex server.
  name=$(rex --autostart=false session inspect "$REX_SESSION" --json 2>/dev/null |
    sed -n 's/^  "label": "\(.*\)",\{0,1\}$/\1/p' | head -n 1 |
    sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/[[:space:]@/][[:space:]@/]*/-/g') || name=
fi
[ -n "$name" ] || name=pifi
PIFI_REX_SESSION=$name
export PIFI_REX_SESSION

ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/pifi-rex/$name.env"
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
  lock="${XDG_STATE_HOME:-$HOME/.local/state}/pifi-rex/$name/daemon.lock"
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
exec ${PIFI_CLI:-pifi} client "$@" --kind rex
