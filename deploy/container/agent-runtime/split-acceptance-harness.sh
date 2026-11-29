#!/usr/bin/env bash
# Usage: split-acceptance-harness.sh [--docker | --preview /absolute/frontend/build]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
deploy="${root}/deploy/container/agent-runtime"
cd "${root}"

mode="${1:-}"
if [[ -n "${mode}" && "${mode}" != "--docker" && "${mode}" != "--preview" ]]; then
  echo "Expected --docker or --preview" >&2
  exit 2
fi
if [[ -z "${mode}" ]]; then
  ./node_modules/.bin/vitest run \
    packages/backend/tests/split-launch-acceptance.test.ts \
    packages/backend/tests/child-agent-base.gates.test.ts \
    packages/agent-runtime/tests/dc-agent-helper-core.test.ts \
    packages/agent-runtime/tests/control-protocol.test.ts \
    packages/agent-runtime/tests/launch-credential.test.ts
  exit
fi

frontend=""
if [[ "${mode}" == "--preview" ]]; then
  frontend="$(realpath "${2:?Pass an absolute path to a production frontend build}")"
  if [[ ! -f "${frontend}/index.html" ]]; then
    echo "Missing frontend index.html" >&2
    exit 2
  fi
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
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "${context}/source" "${context}/manifests"
git -c tar.umask=0022 archive "${revision}" | tar -x -C "${context}/source"
git -c tar.umask=0022 archive "${revision}" package.json bun.lock bunfig.toml vendor 'packages/*/package.json' |
  tar -x -C "${context}/manifests"
cp -- "$(command -v bun)" "${context}/bun"
printf 'Split acceptance revision %s\n' "${revision}"
docker build -f "${archived_deploy}/Containerfile.split" -t "${DC_SPLIT_IMAGE}" "${context}"
if [[ -n "${frontend}" ]]; then
  export DC_SPLIT_PREVIEW_FRONTEND="${frontend}"
  cat > "${context}/preview.yaml" <<'YAML'
services:
  dc-split-be:
    environment:
      FE_STATIC_DIR: /preview-frontend
      DC_DEPLOYMENT: split-preview
    volumes:
      - type: bind
        source: ${DC_SPLIT_PREVIEW_FRONTEND}
        target: /preview-frontend
        read_only: true
YAML
  compose+=(-f "${context}/preview.yaml")
fi
"${compose[@]}" up -d

if [[ "${mode}" == "--preview" ]]; then
  echo "Split preview endpoint: http://$("${compose[@]}" port dc-split-be 18400)"
  echo "Keep this process running while testing. Send TERM to PID $$ to clean up this preview."
  while sleep 5; do :; done
fi
ln -s "${root}/node_modules" "${context}/source/node_modules"
# The acceptance client must apply TCP backpressure when intentionally paused.
if ! node "${context}/source/packages/backend/tests/split-compose-e2e.mjs" "${archived_deploy}/compose-split.yaml" "${project}"; then
  "${compose[@]}" logs --tail 60
  "${compose[@]}" exec -T dc-split-agents journalctl -u dc-launcher --no-pager -n 40 || true
  "${compose[@]}" exec -T dc-split-agents journalctl -u 'dc-agent@*' --no-pager -n 40 || true
  exit 1
fi
