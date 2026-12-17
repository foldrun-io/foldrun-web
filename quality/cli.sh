#!/usr/bin/env bash
# Use the project-route CLI from foldrun-cli#823 until its npm release.
# QUALITY_CLI can select a released version or another npm package specifier.
set -euo pipefail
QUALITY_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
. "$QUALITY_DIR/.state/env"
cli=${QUALITY_CLI:-https://codeload.github.com/foldrun-io/foldrun-cli/tar.gz/689b9752d9e45c2f53449fad94df5f18b15dafdd}

exec docker run --rm --network host \
  -e FOLDRUN_URL="$QUALITY_URL" -e FOLDRUN_TOKEN="$QUALITY_TOKEN" -e NO_COLOR=1 \
  -v "$QUALITY_DIR/fixtures:/fixtures:ro" -w /fixtures "${QUALITY_NODE_IMAGE:-node:22-slim}" \
  npx -y "foldrun@$cli" "$@"
