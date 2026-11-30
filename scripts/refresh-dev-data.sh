#!/usr/bin/env bash
# Refresh the dev deployment with a snapshot of production's data (production is only read):
#   1. stop dev's coordinator and host agents (NUC containers, this Mac's launchd agent);
#   2. back up production's coordinator and restore it into dev's data directory, then keep dev's own
#      sign-ins, passkeys, push subscriptions and GitHub token and pause dispatch (dev-refresh.mjs);
#   3. copy each production host's database for dev's host agent, detach its terminal sessions, and give
#      dev's host agent production's host identity, so every copied session is on a host dev can use;
#   4. start dev again.
# Continue a session in dev only when it is not running in production: both would write the same
# Pi session file. deploy-dev.sh runs this once a day; run it alone to refresh now.
set -euo pipefail

cd "$(dirname "$0")/.."
. scripts/lib.sh

IMAGE=ghcr.io/justmytwospence/switchyard:dev
DEV_COMPOSE=switchyard-dev/docker-compose.yaml
LABEL=com.switchyard.host.dev
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
MAC_PROD_STATE="$HOME/Library/Application Support/switchyard"
MAC_DEV_STATE="$HOME/Library/Application Support/switchyard-dev"
MAC_PROD_CONFIG="$HOME/.config/switchyard/host.json"
MAC_DEV_CONFIG="$HOME/.config/switchyard-dev/host.json"
STOPPED=0

cleanup() {
  local status=$?
  ssh "$NUC" "rm -f $HOMELAB/switchyard/data/backup/dev-refresh.db /tmp/dev-refresh.mjs" >/dev/null 2>&1 || true
  if [ "$STOPPED" = 1 ]; then
    echo "Dev is stopped; rerun scripts/refresh-dev-data.sh" >&2
  fi
  exit "$status"
}
trap cleanup EXIT

scp -q scripts/dev-refresh.mjs "$NUC:/tmp/dev-refresh.mjs"

step "Stopping dev"
ssh "$NUC" "cd $HOMELAB && docker compose -f $DEV_COMPOSE pull -q && docker compose -f $DEV_COMPOSE stop && rm -f switchyard-dev/data/coordinator.lock"
STOPPED=1
MAC=0
if [ -f "$PLIST" ]; then
  MAC=1
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
else
  echo "No Mac dev host agent: skipping the Mac"
fi

step "Copying production's coordinator"
ssh "$NUC" "docker exec switchyard rm -f /data/backup/dev-refresh.db && docker exec switchyard switchyard coordinator backup /data/backup/dev-refresh.db"

step "Restoring into dev"
ssh "$NUC" bash -s <<EOF
set -euo pipefail
cd $HOMELAB
docker run --rm -v "\$PWD/switchyard-dev/data:/data" -v "\$PWD/switchyard/data/backup/dev-refresh.db:/backup.db:ro" $IMAGE coordinator restore /backup.db --data-dir /data
docker run --rm --entrypoint node -v "\$PWD/switchyard-dev/data:/data" -v /tmp/dev-refresh.mjs:/dev-refresh.mjs:ro $IMAGE /dev-refresh.mjs coordinator /data
rm -f switchyard-dev/data/coordinator.db.bak-*
touch switchyard-dev/data/.dev-refresh
EOF

step "NUC host"
ssh "$NUC" bash -s <<EOF
set -euo pipefail
S=\$HOME/.local/state/switchyard-dev
rm -f "\$S/host.db" "\$S/host.db-wal" "\$S/host.db-shm"
docker exec -u 1000 switchyard-host node /app/packages/cli/dist/main.js host backup --state-dir /home/spencer/.local/state/switchyard /home/spencer/.local/state/switchyard-dev/host.db
docker run --rm --user 1000 --entrypoint node -v "\$S:/state" -v /tmp/dev-refresh.mjs:/dev-refresh.mjs:ro $IMAGE /dev-refresh.mjs host /state/host.db
docker run --rm --user 1000 --entrypoint node -v "\$HOME/.config/switchyard:/prod:ro" -v "\$HOME/.config/switchyard-dev:/devcfg" -v /tmp/dev-refresh.mjs:/dev-refresh.mjs:ro $IMAGE /dev-refresh.mjs identity /prod/host.json /devcfg/host.json
EOF

step "Starting dev"
ssh "$NUC" "cd $HOMELAB && docker compose -f $DEV_COMPOSE up -d"

if [ "$MAC" = 1 ]; then
  step "Mac host"
  rm -f "$MAC_DEV_STATE/host.db" "$MAC_DEV_STATE/host.db-wal" "$MAC_DEV_STATE/host.db-shm"
  # Production's own CLI makes the copy (deploy-dev may be rebuilding this checkout meanwhile).
  node /opt/homebrew/lib/node_modules/@spencerboucher/switchyard/dist/switchyard.mjs host backup --state-dir "$MAC_PROD_STATE" "$MAC_DEV_STATE/host.db"
  node scripts/dev-refresh.mjs host "$MAC_DEV_STATE/host.db"
  node scripts/dev-refresh.mjs identity "$MAC_PROD_CONFIG" "$MAC_DEV_CONFIG"
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || { sleep 1; launchctl bootstrap "gui/$(id -u)" "$PLIST"; }
fi
STOPPED=0

step "Dev now mirrors prod"
echo "https://dev.switchyard.$DOMAIN"
echo "Dispatch is paused in dev. Continue a session in dev only when it is not running in prod."
