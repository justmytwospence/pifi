#!/usr/bin/env bash
# Promote dev to main: fast-forward origin/main to the pushed, CI-green dev HEAD, then move
# https://switchyard.spencerboucher.com, which serves main's web app (the web-main workflow retags
# the :web-main image; this script deploys it). The backend is deployed by deploy-dev.sh.
# A v* tag is only a public release (npm and the image), see docs/development.md, Releases.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/lib.sh
[ "$(git rev-parse --abbrev-ref HEAD)" = dev ] || { echo "Not on dev" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Working tree is not clean" >&2; exit 1; }
git fetch -q origin dev main
SHA=$(git rev-parse HEAD)
[ "$SHA" = "$(git rev-parse origin/dev)" ] || { echo "HEAD is not origin/dev; push first" >&2; exit 1; }
CONC=$(gh run list -R "$REPO" --workflow ci --commit "$SHA" --json conclusion,event \
  --jq '[.[] | select(.event == "push")][0].conclusion // empty')
[ "$CONC" = success ] || { echo "CI on ${SHA:0:7} is '${CONC:-still running or missing}'; wait for it or fix it" >&2; exit 1; }
git merge-base --is-ancestor origin/main "$SHA" || {
  echo "main has commits dev lacks; merge origin/main into dev first" >&2; exit 1; }
git push origin "$SHA:refs/heads/main"
echo "main is now ${SHA:0:7}"

step "Waiting for :web-main at ${SHA:0:7} (web-main workflow)"
for _ in $(seq 1 60); do [ "$(tag_revision web-main)" = "$SHA" ] && break; sleep 5; done
[ "$(tag_revision web-main)" = "$SHA" ] || {
  echo "Timed out: https://github.com/$REPO/actions/workflows/web-main.yml" >&2
  exit 1
}
step "Deploying main's web app on $NUC"
ssh "$NUC" "cd $HOMELAB && docker compose -f switchyard/docker-compose.yaml pull -q switchyard-web-main \
  && docker compose -f switchyard/docker-compose.yaml up -d switchyard-web-main"
REV=$(image_revision switchyard-web-main)
[ "$REV" = "$SHA" ] || { echo "switchyard-web-main runs $REV, expected $SHA" >&2; exit 1; }
echo "https://switchyard.$DOMAIN serves main at ${SHA:0:7}. Tag vX.Y.Z only to publish a public release."
