#!/usr/bin/env bash
# Pre-push check: Biome, the TypeScript build, the test tiers, the site's doc listing, the deploy
# templates and the fast test tier (about 10 s), so lint, type and logic errors in pure code never
# cost a CI round trip.
# It is the whole local gate: CI runs the slow shards, plugin compatibility and the browser smoke. Register once
# per clone (docs/development.md); skip it for one push with git push --no-verify. It checks the
# working tree, not exactly the pushed commits.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [ ! -d node_modules ]; then
  echo "pre-push: no node_modules here; run pnpm install (check skipped)" >&2
  exit 0
fi
pnpm exec biome check .
pnpm exec tsc -b
pnpm test:tiers
node site/scripts/check-sources.mjs
pnpm test:deploy
pnpm test:fast
