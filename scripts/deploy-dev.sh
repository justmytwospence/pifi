#!/usr/bin/env bash
# Deploy origin/dev, from any checkout whose HEAD is origin/dev (the main checkout, or a worktree
# right after `git push origin HEAD:dev`): the one Switchyard backend (coordinator, NUC host, this
# Mac's host agent) and the dev web app at https://dev.switchyard.spencerboucher.com.
#   1. wait for CI to push the :dev and :web-dev images built from that commit (the tests keep
#      running; promote.sh requires them), and back up the coordinator database when the new image
#      brings migrations;
#   2. on the NUC, pull and recreate the coordinator, the NUC host and the dev web app (homelab's
#      switchyard stack) and check each runs this commit;
#   3. on this Mac, build that commit (alongside CI) into its own directory, $APP, and restart the
#      host agent (launchd com.switchyard.host) on it. No checkout is touched, so a deploy never
#      waits on, or rewrites, the main checkout or another session's files.
# https://switchyard.spencerboucher.com keeps serving main's web app (scripts/promote.sh moves it).
# Branches use scripts/preview.sh.
set -euo pipefail

cd "$(dirname "$0")/.."
. scripts/lib.sh
[ $# -eq 0 ] || { echo "Usage: scripts/deploy-dev.sh" >&2; exit 2; }
URL=https://dev.switchyard.$DOMAIN
LABEL=com.switchyard.host
COMPOSE="docker compose -f switchyard/docker-compose.yaml"

APP="$HOME/Library/Application Support/switchyard-app"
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

wait_for_image "$SHA" dev web-dev
wait_for_image "$SHA" dev dev

step "Checking migrations"
NEW=$(tag_label dev switchyard.migration)
OLD=$(ssh "$NUC" "docker inspect switchyard --format '{{index .Config.Labels \"switchyard.migration\"}}'" 2>/dev/null || true)
if [ -z "$NEW" ] || [ -z "$OLD" ] || [ "$NEW" -gt "$OLD" ]; then
  step "Backing up the coordinator database (migrations ${OLD:-unknown} -> ${NEW:-unknown})"
  ssh "$NUC" "docker exec switchyard sh -c 'rm -f /data/backup/pre-${SHA:0:7}.db && switchyard coordinator backup /data/backup/pre-${SHA:0:7}.db' \
    && cd $HOMELAB/switchyard/data/backup && ls -1t pre-*.db | tail -n +3 | xargs -r rm -f"
else
  echo "No new migrations (level $OLD)"
fi

step "Deploying :dev and :web-dev on $NUC"
ssh "$NUC" "cd $HOMELAB && $COMPOSE pull -q switchyard switchyard-host switchyard-web-dev \
  && $COMPOSE up -d switchyard switchyard-host switchyard-web-dev"
for c in switchyard switchyard-host switchyard-web-dev; do
  REV=$(image_revision "$c")
  [ "$REV" = "$SHA" ] || { echo "$c runs $REV, expected $SHA" >&2; exit 1; }
  echo "$c runs $REV"
done

if [ -n "$BUILD_PID" ]; then
  step "Restarting $LABEL on ${SHA:0:7} ($APP)"
  wait "$BUILD_PID" || { echo "Building the Mac host failed:" >&2; cat "$BUILD_LOG" >&2; exit 1; }
  rm -rf "$APP.old"
  [ ! -d "$APP" ] || mv "$APP" "$APP.old"
  mv "$APP.next" "$APP"
  if grep -qF "$APP/packages/cli/dist/main.js" "$PLIST"; then
    launchctl kickstart -k "gui/$(id -u)/$LABEL"
  else
    # First deploy since it ran from the npm install (or an older app directory): point the
    # service at $APP, keeping its config and state.
    args=$(plutil -extract ProgramArguments json -o - "$PLIST")
    arg_after() { jq -r --arg f "$1" '. as $a | ($a | index($f)) as $i | $a[$i + 1]' <<<"$args"; }
    # Run it with the service's own Node (the plist is [zsh, -c, exec, NODE, SCRIPT, host, run, ...]).
    node_bin=$(jq -r '.[3]' <<<"$args")
    cfg=$(arg_after --config)
    state=$(arg_after --state-dir)
    if [ -z "$cfg" ] || [ "$cfg" = null ] || [ -z "$state" ] || [ "$state" = null ]; then
      echo "$PLIST has no --config/--state-dir; reinstall it with host install-service" >&2
      exit 1
    fi
    "$node_bin" "$APP/packages/cli/dist/main.js" host install-service --config "$cfg" --state-dir "$state"
  fi
  rm -rf "$APP.old"
fi

step "Ready for review"
echo "$URL  (dev web app; backend at ${SHA:0:7})"
report_tests
