# Shared by scripts/deploy-dev.sh, scripts/promote.sh and scripts/preview.sh (sourced, not run).
REPO=justmytwospence/switchyard
NUC=${SWITCHYARD_DEV_NUC:-nuc}
HOMELAB=${SWITCHYARD_DEV_HOMELAB:-'~/Projects/homelab'}
DOMAIN=spencerboucher.com

step() { printf '\n==> [%ss] %s\n' "$SECONDS" "$*"; }

# require_pushed <branch>: a clean checkout of <branch> whose HEAD is origin/<branch>. Sets SHA.
require_pushed() {
  local branch=$1
  step "Checking $branch is clean and pushed"
  [ "$(git rev-parse --abbrev-ref HEAD)" = "$branch" ] || { echo "Not on $branch" >&2; exit 1; }
  local dirty
  dirty=$(git status --porcelain)
  [ -z "$dirty" ] || { echo "Working tree is not clean:" >&2; echo "$dirty" >&2; exit 1; }
  git fetch -q origin "$branch"
  SHA=$(git rev-parse HEAD)
  [ "$SHA" = "$(git rev-parse "origin/$branch")" ] || {
    echo "HEAD ($SHA) is not origin/$branch; push first" >&2
    exit 1
  }
  echo "$SHA"
}

# find_ci_run <sha> <branch>: the push CI run of <branch> at <sha> (sets RUN). The branch matters:
# a new branch cut from dev shares dev's commit but has its own run.
find_ci_run() {
  local sha=$1 branch=$2
  RUN=""
  for _ in $(seq 1 60); do
    RUN=$(gh run list -R "$REPO" --workflow ci --branch "$branch" --commit "$sha" --json databaseId,event \
      --jq '[.[] | select(.event == "push")][0].databaseId // empty')
    [ -n "$RUN" ] && return 0
    sleep 5
  done
  echo "No CI run found for $sha on $branch" >&2
  exit 1
}

# tag_label <tag> <label>: an image label of ghcr's <tag> (the amd64 image of an index), read
# anonymously from the registry; empty when the tag or label does not exist.
tag_label() {
  local api=https://ghcr.io/v2/$REPO token manifest digest config
  local accept=application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json
  accept=$accept,application/vnd.docker.distribution.manifest.list.v2+json
  accept=$accept,application/vnd.docker.distribution.manifest.v2+json
  token=$(curl -fsS "https://ghcr.io/token?scope=repository:$REPO:pull" | jq -r .token) || return 0
  manifest=$(curl -fs -H "Authorization: Bearer $token" -H "Accept: $accept" "$api/manifests/$1") ||
    return 0
  digest=$(jq -r '[.manifests[]? | select(.platform.architecture == "amd64")][0].digest // empty' \
    <<<"$manifest")
  if [ -n "$digest" ]; then
    manifest=$(curl -fs -H "Authorization: Bearer $token" -H "Accept: $accept" "$api/manifests/$digest") ||
      return 0
  fi
  config=$(jq -r '.config.digest // empty' <<<"$manifest")
  [ -n "$config" ] || return 0
  curl -fsSL -H "Authorization: Bearer $token" "$api/blobs/$config" |
    jq -r --arg l "$2" '.config.Labels[$l] // empty'
}

# tag_revision <tag>: the commit (org.opencontainers.image.revision) ghcr's <tag> was built from.
tag_revision() { tag_label "$1" org.opencontainers.image.revision; }

# wait_for_image <sha> <branch> <tag>: wait until ghcr's <tag> is the image built from <sha>. CI's
# image job pushes it about 40 s before the job ends (the build cache export comes after), so this
# watches the registry and only consults the job to fail fast. The tests run alongside and keep
# running; promote.sh requires the whole run to pass.
wait_for_image() {
  local sha=$1 branch=$2 tag=$3 state=""
  step "Waiting for the :$tag image (CI image job) on $branch at ${sha:0:7}"
  find_ci_run "$sha" "$branch"
  for i in $(seq 1 240); do
    if [ "$(tag_revision "$tag")" = "$sha" ]; then
      echo "Image :$tag is ${sha:0:7} (CI run $RUN)"
      return 0
    fi
    if [ $((i % 3)) = 1 ]; then
      state=$(gh run view -R "$REPO" "$RUN" --json jobs \
        --jq '[.jobs[] | select(.name == "image")][0] | "\(.status) \(.conclusion)"')
      case "$state" in
        "completed cancelled") echo "CI run $RUN was cancelled (superseded by a newer push?); deploy the latest commit" >&2; exit 1 ;;
        "completed success") ;;
        completed*) echo "The image job failed: https://github.com/$REPO/actions/runs/$RUN" >&2; exit 1 ;;
      esac
    fi
    sleep 5
  done
  echo "Timed out waiting for :$tag at ${sha:0:7} (CI run $RUN)" >&2
  exit 1
}

# report_tests: where the still-running tests can be followed (call after wait_for_image).
report_tests() {
  echo "Tests: https://github.com/$REPO/actions/runs/$RUN (promote.sh requires them green)"
}

# image_revision <container>: the commit the NUC container's image was built from.
image_revision() {
  ssh "$NUC" "docker inspect $1 --format '{{index .Config.Labels \"org.opencontainers.image.revision\"}}'"
}
