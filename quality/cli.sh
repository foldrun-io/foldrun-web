#!/usr/bin/env bash
# Use the project-route CLI merged on foldrun-cli main (R1a, #823) until its npm release.
# QUALITY_CLI can select a released version or another npm package specifier.
set -euo pipefail
QUALITY_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
. "$QUALITY_DIR/.state/env"
cli=${QUALITY_CLI:-https://codeload.github.com/foldrun-io/foldrun-cli/tar.gz/ecf9540308e6c9718377d13a7b388f18944dd6e5}

exec docker run --rm --network host \
  -e FOLDRUN_URL="$QUALITY_URL" -e FOLDRUN_TOKEN="$QUALITY_TOKEN" -e NO_COLOR=1 \
  -v "$QUALITY_DIR/fixtures:/fixtures:ro" -w /fixtures "${QUALITY_NODE_IMAGE:-node:22-slim}" \
  npx -y "foldrun@$cli" "$@"
