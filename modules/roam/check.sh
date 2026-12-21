#!/usr/bin/env bash
# Checks and tests this plugin against the installed Pi Roam, never changing it: a copy of the module and of Pi Roam's
# packages in a temporary folder with its own HOME. Usage: bash modules/roam/check.sh
set -euo pipefail
RUNTIME="${PI_ROAM_RUNTIME:-/Applications/Pi Roam.app/Contents/Resources/runtime}"
NODE="$RUNTIME/node/bin/node"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -x "$NODE" ] || { echo "Pi Roam's runtime is not at $RUNTIME" >&2; exit 1; }
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export HOME="$WORK/home"
mkdir -p "$HOME"
# The page tests' tools, installed alone in the parent so they never reach the checkout.
mkdir -p "$WORK/tools"
(cd "$WORK/tools" && npm init -y >/dev/null && npm install --ignore-scripts --no-save --package-lock=false \
  @testing-library/dom@10.4.2 @testing-library/user-event@14.6.14 jsdom@31.0.1 >/dev/null)
# Pi Roam's packages beside the plugin, not inside it: a plugin never holds another (Node finds them one level up).
mkdir -p "$WORK/plugin"
cp -R "$HERE"/. "$WORK/plugin/"
rm -f "$WORK/plugin/check.sh"
cp -R "$RUNTIME/pi-roam/node_modules" "$WORK/node_modules"
cp -R "$WORK/tools/node_modules"/. "$WORK/node_modules/"
cd "$WORK/plugin"
PIROAM="../node_modules/@earendil-works/pi-roam/dist/pi-roam.js"
"$NODE" "$PIROAM" plugin check .
"$NODE" --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register \
  --test --test-timeout=120000 --test-force-exit test/project.test.ts test/publish.test.ts test/server.test.ts
"$NODE" --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/page \
  --test --test-timeout=120000 --test-force-exit test/page.test.tsx
