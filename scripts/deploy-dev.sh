#!/usr/bin/env bash
# Deploy origin/dev to https://dev.switchyard.spencerboucher.com, from any checkout whose HEAD is
# origin/dev (the main checkout, or a worktree right after `git push origin HEAD:dev`):
#   1. wait for CI to push ghcr.io/justmytwospence/switchyard:dev built from that commit (the tests
#      keep running; promote.sh requires them);
#   2. on the NUC, pull and recreate the dev coordinator and its host (homelab's switchyard-dev
#      compose project) and check the running image is this commit. When dev's data is more than a
#      day old (--refresh forces it, --no-refresh skips it), scripts/refresh-dev-data.sh does this
#      step and first refreshes dev from a snapshot of production's data;
#   3. on this Mac, build that commit (alongside CI) into its own directory, $APP, and restart the dev
#      host agent (launchd com.switchyard.host.dev) on it. No checkout is touched, so a deploy never
#      waits on, or rewrites, the main checkout or another session's files.
# Prints the URL and revision for review. Branches use scripts/preview.sh instead.
set -euo pipefail

cd "$(dirname "$0")/.."
. scripts/lib.sh
REFRESH=auto
for arg in "$@"; do
  case "$arg" in
    --refresh) REFRESH=always ;;
    --no-refresh) REFRESH=never ;;
    *) echo "Usage: scripts/deploy-dev.sh [--refresh|--no-refresh]" >&2; exit 2 ;;
  esac
done
URL=https://dev.switchyard.$DOMAIN
LABEL=com.switchyard.host.dev

APP="$HOME/Library/Application Support/switchyard-dev-app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

step "Checking HEAD is origin/dev"
git fetch -q origin dev
SHA=$(git rev-parse origin/dev)
[ "$(git rev-parse HEAD)" = "$SHA" ] || {
  echo "HEAD is not origin/dev ($SHA); push it first (git push origin HEAD:dev)" >&2
  exit 1
}
echo "$SHA"

# build_mac_host: a fresh tree of $SHA in $APP.next, installed (from pnpm's store) and built.
build_mac_host() {
  rm -rf "$APP.next"
  mkdir -p "$APP.next"
  git archive "$SHA" | tar -x -C "$APP.next"
  (cd "$APP.next" && pnpm install --frozen-lockfile --prefer-offline && pnpm build)
}
BUILD_PID=""
if [ -f "$PLIST" ]; then
  BUILD_LOG=$(mktemp)
  build_mac_host >"$BUILD_LOG" 2>&1 &
  BUILD_PID=$!
fi

wait_for_image "$SHA" dev dev

if [ "$REFRESH" = auto ]; then
  FRESH=$(ssh "$NUC" "find $HOMELAB/switchyard-dev/data/.dev-refresh -mmin -1440 2>/dev/null" || true)
  if [ -n "$FRESH" ]; then REFRESH=never; else REFRESH=always; fi
fi
if [ "$REFRESH" = always ]; then
  step "Refreshing dev from production, then deploying :dev on $NUC"
  scripts/refresh-dev-data.sh
else
  step "Deploying :dev on $NUC"
  ssh "$NUC" "cd $HOMELAB && docker compose -f switchyard-dev/docker-compose.yaml pull -q \
    && docker compose -f switchyard-dev/docker-compose.yaml up -d"
fi
REV=$(image_revision switchyard-dev)
[ "$REV" = "$SHA" ] || { echo "switchyard-dev runs $REV, expected $SHA" >&2; exit 1; }
echo "switchyard-dev runs $REV"

if [ -n "$BUILD_PID" ]; then
  step "Restarting $LABEL on ${SHA:0:7} ($APP)"
  wait "$BUILD_PID" || { echo "Building the Mac host failed:" >&2; cat "$BUILD_LOG" >&2; exit 1; }
  rm -rf "$APP.old"
  [ ! -d "$APP" ] || mv "$APP" "$APP.old"
  mv "$APP.next" "$APP"
  if grep -qF "$APP/packages/cli/dist/main.js" "$PLIST"; then
    launchctl kickstart -k "gui/$(id -u)/$LABEL"
  else
    # First deploy since it ran from a checkout: point the service at $APP, keeping its config
    # and state.
    args=$(plutil -extract ProgramArguments json -o - "$PLIST")
    arg_after() { jq -r --arg f "$1" '. as $a | ($a | index($f)) as $i | $a[$i + 1]' <<<"$args"; }
    # Run it with the service's own Node, which install-service writes into the new plist.
    node_bin=$(jq -r '(map(test("/packages/cli/dist/main\\.js$")) | index(true)) as $i | .[$i - 1]' \
      <<<"$args")
    "$node_bin" "$APP/packages/cli/dist/main.js" host install-service --instance dev \
      --config "$(arg_after --config)" --state-dir "$(arg_after --state-dir)"
  fi
  rm -rf "$APP.old"
fi

step "Ready for review"
echo "$URL  (revision ${SHA:0:7})"
report_tests
