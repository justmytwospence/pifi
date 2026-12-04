#!/usr/bin/env bash
# Branch previews, in one of two forms:
#   frontend  the branch's web app (ghcr.io/justmytwospence/pifi:web-br-<slug>) at
#             https://<slug>.pifi.spencerboucher.com, against the one real backend and signed
#             in like pifi.spencerboucher.com. It acts on real data. The default when the
#             branch changes only packages/web/, docs/, site/ or top-level *.md.
#   backend   a coordinator per branch on the NUC, from the branch's CI image (:br-<slug>), at
#             https://<slug>.pifi-dev.spencerboucher.com with pairing-only sign-in, seeded with a
#             copy of the real backend's data (projects, sessions, transcripts), plus the NUC
#             (the branch image) and this Mac (this checkout's build, launchd
#             com.pifi.host.pv-<slug>) as hosts under their real identities, each on a copy of
#             its host database. The copy keeps to itself: no push, dispatch paused, automations
#             off, projects start no sessions and remove no worktrees, and sessions working in
#             the real backend sleep. Continue a session in a preview only when it is not running
#             in the real backend: both would write its Pi session file.
#
#   scripts/preview.sh up [--frontend|--backend] [--reseed] [branch]   deploy the pushed branch (default: the current one)
#   scripts/preview.sh reseed [branch] copy the real backend's data into the backend preview again
#   scripts/preview.sh pair [branch]   print a fresh single-use sign-in link (backend previews)
#   scripts/preview.sh down [branch]   remove the preview (and its data and Mac host agent)
#   scripts/preview.sh ls              list previews
#   scripts/preview.sh prune           remove previews whose branch is gone or merged into dev
set -euo pipefail

cd "$(dirname "$0")/.."
. scripts/lib.sh

usage() { sed -n '/^#   scripts\/preview.sh /s/^# \{0,1\}//p' "$0" >&2; exit 2; }

setup() {
  BRANCH=${1:-$(git rev-parse --abbrev-ref HEAD)}
  SLUG=$(scripts/preview-slug.sh "$BRANCH")
  NAME=pifi-preview-$SLUG
  HOST=$SLUG.pifi-dev.$DOMAIN
  URL=https://$HOST
  IMAGE=ghcr.io/justmytwospence/pifi:br-$SLUG
  WEB_NAME=pifi-web-pv-$SLUG
  WEB_HOST=$SLUG.pifi.$DOMAIN
  WEB_IMAGE=ghcr.io/justmytwospence/pifi:web-br-$SLUG
  DIR="\$HOME/.local/share/pifi-previews/$SLUG" # expanded on the NUC
  CFG=$HOME/.config/pifi-preview/$SLUG
  STATE="$HOME/Library/Application Support/pifi-preview/$SLUG"
  NUC_CFG="\$HOME/.config/pifi-preview/$SLUG" # expanded on the NUC
  NUC_STATE="\$HOME/.local/state/pifi-preview/$SLUG"
  LABEL=com.pifi.host.pv-$SLUG
  PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
}

refuse_trunk() {
  case "$BRANCH" in
    main | dev) echo "main and dev deploy with scripts/promote.sh and scripts/deploy-dev.sh" >&2; exit 1 ;;
  esac
  case "$SLUG" in
    dev | main) echo "the slug $SLUG is taken by a deployment; rename the branch" >&2; exit 1 ;;
  esac
}

# preview_mode: frontend when the branch changes only the web app and docs, else backend.
preview_mode() {
  local files
  git fetch -q origin dev
  files=$(git diff --name-only "$(git merge-base origin/dev HEAD)" HEAD)
  if printf '%s' "$files" | grep -qvE '^(packages/web/|docs/|site/|[^/]+\.md$)'; then
    echo backend
  else
    echo frontend
  fi
}

backend_exists() { ssh "$NUC" "docker ps -a --format '{{.Names}}'" | grep -qx "$NAME"; }

pair_link() {
  backend_exists || { echo "$SLUG has no backend preview" >&2; exit 1; }
  ssh -t "$NUC" "docker exec $NAME pifi pair"
}

up_frontend() {
  wait_for_image "$SHA" "$BRANCH" "web-br-$SLUG"
  step "Starting $WEB_NAME on $NUC"
  ssh "$NUC" "NAME=$WEB_NAME IMAGE=$WEB_IMAGE HOST=$WEB_HOST \
    docker compose -p $WEB_NAME -f - up -d --wait" < deploy/preview-web.compose.yaml
  REV=$(image_revision "$WEB_NAME")
  [ "$REV" = "$SHA" ] || { echo "$WEB_NAME runs $REV, expected $SHA" >&2; exit 1; }
  step "Preview ready"
  echo "https://$WEB_HOST  (revision ${SHA:0:7}; frontend against the real backend)"
  report_tests
}

up() {
  local mode=""
  case "${1:-}" in
    --frontend) mode=frontend; shift ;;
    --backend) mode=backend; shift ;;
  esac
  local reseed=0
  if [ "${1:-}" = --reseed ]; then reseed=1; shift; fi
  setup "$@"
  refuse_trunk
  require_pushed "$BRANCH"
  [ -n "$mode" ] || mode=$(preview_mode)
  echo "Preview mode: $mode"
  if [ "$mode" = frontend ]; then up_frontend; return; fi
  [ -d node_modules ] || pnpm install --frozen-lockfile
  local build_log build_pid
  build_log=$(mktemp)
  pnpm build >"$build_log" 2>&1 &
  build_pid=$!
  wait_for_image "$SHA" "$BRANCH" "br-$SLUG"

  wait "$build_pid" || { echo "pnpm build failed:" >&2; cat "$build_log" >&2; exit 1; }
  if [ "$reseed" = 1 ] || [ ! -f "$CFG/.seeded" ]; then seed; fi

  step "Starting $NAME on $NUC"
  compose_up
  REV=$(image_revision "$NAME")
  [ "$REV" = "$SHA" ] || { echo "$NAME runs $REV, expected $SHA" >&2; exit 1; }
  echo "$NAME runs $REV"

  step "Host agent on this Mac ($LABEL)"
  if [ -f "$PLIST" ]; then
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl kickstart -k "gui/$(id -u)/$LABEL"
  else
    node packages/cli/dist/main.js host install-service --instance "pv-$SLUG" \
      --config "$CFG/host.json" --state-dir "$STATE"
  fi

  step "Preview ready"
  echo "$URL  (revision ${SHA:0:7})"
  report_tests
  echo "Seeded from the real backend: continue a session here only when it is not running there."
  pair_link
}

compose_up() {
  ssh "$NUC" "mkdir -p $DIR/data && NAME=$NAME IMAGE=$IMAGE HOST=$HOST DIR=$DIR \
    HOST_CONFIG=$NUC_CFG/host.json HOST_STATE=$NUC_STATE HOMELAB_DIR=$HOMELAB \
    docker compose -p $NAME -f - up -d --wait" < deploy/preview.compose.yaml
}

# seed: replace the preview's data with copies of the real backend's, which it only reads: the
# coordinator database, and each host's database and identity (preview-seed.mjs keeps them inert).
seed() {
  step "Seeding $SLUG from the real backend"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  ssh "$NUC" "docker compose -p $NAME down 2>/dev/null; docker pull -q $IMAGE >/dev/null"
  scp -q scripts/preview-seed.mjs "$NUC:/tmp/preview-seed-$SLUG.mjs"
  ssh "$NUC" bash -s <<REMOTE
set -euo pipefail
SEED=/tmp/preview-seed-$SLUG.mjs
cd $HOMELAB/pifi/data/backup
docker exec pifi sh -c 'rm -f /data/backup/preview-$SLUG.db && pifi coordinator backup /data/backup/preview-$SLUG.db'
rm -rf $DIR/data && mkdir -p $DIR/data
docker run --rm -v $DIR/data:/data -v "\$PWD/preview-$SLUG.db:/backup.db:ro" $IMAGE coordinator restore /backup.db --data-dir /data
rm -f preview-$SLUG.db $DIR/data/coordinator.db.bak-*
docker run --rm --entrypoint node -v $DIR/data:/data -v "\$SEED:/seed.mjs:ro" $IMAGE /seed.mjs coordinator /data/coordinator.db
rm -rf $NUC_STATE && mkdir -p $NUC_STATE $NUC_CFG
docker exec -u 1000 pifi-host node /app/packages/cli/dist/main.js host backup --state-dir /home/spencer/.local/state/pifi $NUC_STATE/host.db
docker run --rm --user 1000 --entrypoint node -v "$NUC_STATE:/state" -v "\$SEED:/seed.mjs:ro" $IMAGE /seed.mjs host /state/host.db
docker run --rm --user 1000 --entrypoint node -v "\$HOME/.config/pifi:/real:ro" -v "$NUC_CFG:/out" -v "\$SEED:/seed.mjs:ro" $IMAGE /seed.mjs identity /real/host.json /out/host.json http://coordinator:7400
rm -f "\$SEED"
REMOTE
  rm -rf "$STATE" "$CFG"
  mkdir -p "$STATE" "$CFG"
  # The real agent's own CLI copies its live database.
  node "$HOME/Library/Application Support/pifi-app/packages/cli/dist/main.js" host backup \
    --state-dir "$HOME/Library/Application Support/pifi" "$STATE/host.db"
  node scripts/preview-seed.mjs host "$STATE/host.db"
  node scripts/preview-seed.mjs identity "$HOME/.config/pifi/host.json" "$CFG/host.json" "$URL"
  touch "$CFG/.seeded"
}

reseed() {
  backend_exists || { echo "$SLUG has no backend preview; run up" >&2; exit 1; }
  IMAGE=$(ssh "$NUC" "docker inspect $NAME --format '{{.Config.Image}}'")
  seed
  step "Starting $NAME on $NUC"
  compose_up
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl kickstart -k "gui/$(id -u)/$LABEL"
  echo "Reseeded $URL"
}

down() {
  step "Removing preview $SLUG"
  ssh "$NUC" "docker compose -p $WEB_NAME down; docker compose -p $NAME down && rm -rf $DIR $NUC_CFG $NUC_STATE"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  rm -rf "$CFG" "$STATE"
  echo "Removed preview $SLUG"
}

slugs() {
  ssh "$NUC" "docker ps -a --format '{{.Names}}'" |
    sed -n -e 's/^pifi-preview-//p' -e 's/^pifi-web-pv-//p' | sort -u
}

ls_previews() {
  local names s
  names=$(ssh "$NUC" "docker ps -a --format '{{.Names}}'")
  for s in $(slugs); do
    grep -qx "pifi-web-pv-$s" <<<"$names" && echo "$s  frontend https://$s.pifi.$DOMAIN"
    grep -qx "pifi-preview-$s" <<<"$names" && echo "$s  backend https://$s.pifi-dev.$DOMAIN"
  done
  return 0
}

prune() {
  git fetch -q --prune origin
  local s b found reason
  for s in $(slugs); do
    found=""
    for b in $(git for-each-ref --format='%(refname:strip=3)' refs/remotes/origin); do
      [ "$b" = HEAD ] && continue
      if [ "$(scripts/preview-slug.sh "$b")" = "$s" ]; then found=$b; break; fi
    done
    if [ -z "$found" ]; then
      reason="no branch on origin"
    elif git merge-base --is-ancestor "origin/$found" origin/dev; then
      reason="$found merged into dev"
    else
      continue
    fi
    setup "$s"
    down
    echo "pruned $s ($reason)"
  done
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  up) up "$@" ;;
  pair) setup "$@"; refuse_trunk; pair_link ;;
  reseed) setup "$@"; refuse_trunk; reseed ;;
  down) setup "$@"; down ;;
  ls) ls_previews ;;
  prune) prune ;;
  *) usage ;;
esac
