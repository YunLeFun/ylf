#!/bin/sh
set -eu
rev=$(cat .cnb/revision)
printf '%s\n' "$rev" | grep -Eq '^[0-9a-f]{40}$'
test "${CNB_REPO_SLUG_LOWERCASE:?}" = "$(cat .cnb/repository)"
test "${CNB_DOCKER_REGISTRY:?}" = docker.cnb.cool
export DOCKER_BUILDKIT=1
image="$CNB_DOCKER_REGISTRY/$CNB_REPO_SLUG_LOWERCASE:candidate-$rev"
docker build --platform linux/amd64 --label "org.opencontainers.image.revision=$rev" \
  -t "$image" -f "$(cat .cnb/dockerfile)" .
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = linux/amd64
sh .cnb/smoke.sh "$image"
docker push "$image"
