#!/usr/bin/env bash
# Lists the features (feat commits) since the last release that changed no documentation, so the
# docs and the site do not fall behind. Advisory: it prints, and always exits 0. promote.sh runs it.
set -euo pipefail
cd "$(dirname "$0")/.."
last=$(git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || true)
undocumented=""
while read -r sha subject; do
  [ -n "$sha" ] || continue
  if ! git diff-tree --no-commit-id --name-only -r "$sha" \
    | grep -Eq '^(docs/|README\.md|modules/[^/]+/README\.md|site/)'; then
    undocumented+="  $sha $subject"$'\n'
  fi
done < <(git log --format='%h %s' --grep='^feat' "${last:+$last..}HEAD")
if [ -n "$undocumented" ]; then
  echo "Features since ${last:-the start} that touched no docs or site (add a line to docs/, or ignore if internal):"
  printf '%s' "$undocumented"
fi
exit 0
