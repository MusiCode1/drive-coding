#!/usr/bin/env bash
# Usage: split-acceptance-harness.sh [--docker]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
deploy="${root}/deploy/container/agent-runtime"
cd "${root}"

if [[ "${1:-}" != "--docker" ]]; then
  ./node_modules/.bin/vitest run \
    packages/backend/tests/split-launch-acceptance.test.ts \
    packages/backend/tests/child-agent-base.gates.test.ts \
    packages/agent-runtime/tests/dc-agent-helper-core.test.ts \
    packages/agent-runtime/tests/control-protocol.test.ts \
    packages/agent-runtime/tests/launch-credential.test.ts
  exit
fi

context="$(mktemp -d "${TMPDIR:-/tmp}/dc-split-image.XXXXXXXX")"
project="dc-split-${context##*.}"
project="${project,,}"
export DC_SPLIT_IMAGE="${project}:local"
revision="$(git rev-parse --verify HEAD)"
archived_deploy="${context}/source/deploy/container/agent-runtime"
compose=(docker compose -p "${project}" -f "${archived_deploy}/compose-split.yaml")

cleanup() {
  "${compose[@]}" down --volumes >/dev/null 2>&1 || true
  docker image rm "${DC_SPLIT_IMAGE}" >/dev/null 2>&1 || true
  rm -rf -- "${context}"
}
trap cleanup EXIT

mkdir "${context}/source" "${context}/manifests"
git -c tar.umask=0022 archive "${revision}" | tar -x -C "${context}/source"
git -c tar.umask=0022 archive "${revision}" package.json bun.lock bunfig.toml vendor 'packages/*/package.json' |
  tar -x -C "${context}/manifests"
cp -- "$(command -v bun)" "${context}/bun"
printf 'Split acceptance revision %s\n' "${revision}"
docker build -f "${archived_deploy}/Containerfile.split" -t "${DC_SPLIT_IMAGE}" "${context}"
"${compose[@]}" up -d
ln -s "${root}/node_modules" "${context}/source/node_modules"
if ! bun "${context}/source/packages/backend/tests/split-compose-e2e.mjs" "${archived_deploy}/compose-split.yaml" "${project}"; then
  "${compose[@]}" logs --tail 60
  "${compose[@]}" exec -T dc-split-agents journalctl -u dc-launcher --no-pager -n 40 || true
  "${compose[@]}" exec -T dc-split-agents journalctl -u 'dc-agent@*' --no-pager -n 40 || true
  exit 1
fi
