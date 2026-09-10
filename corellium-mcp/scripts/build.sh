#!/usr/bin/env bash
#
# Build the package tree the deb installs from.
#
# Input:  the repo working tree (src/, package.json, package-lock.json).
#         Pass "development" as $1 to skip the production dependency install.
# Output: ./build containing compiled JavaScript under build/src/, package.json,
#         package-lock.json, and — unless building for development — a production
#         node_modules. debian/corellium-mcp.install copies this to
#         /usr/share/corellium/corellium-mcp, so package.json sits beside src/.
#
# Note: tsc's outDir is ./dist for local development; overridden to ./build here.

set -e
rm -rf build

NORMAL="\\033[0m"
RED="\\033[31;1m"
BLUE="\\033[34m"
GREEN="\\033[32;1m"

log() {
  echo -e "$BLUE > $1 $NORMAL"
}

success() {
  echo -e "$GREEN > $1 $NORMAL"
}

error() {
  echo ""
  echo -e "$RED >>> ERROR - $1 $NORMAL"
}

mkdir -p ./build

# Compile into a scratch directory so a failed build never leaves a partial tree.
UNIQUE_ID=$(date +%s)$RANDOM
TEMP_DIR="./build/build-${UNIQUE_ID}"
mkdir -p "$TEMP_DIR"

log "Intermediate directory is $TEMP_DIR"

cleanup() {
  log "Cleaning up $TEMP_DIR..."
  rm -rf "$TEMP_DIR"
}

PACKAGENAME=$(jq --raw-output .name package.json)

log "Compiling ${PACKAGENAME}..."
if ! npx tsc --outDir "$TEMP_DIR" -p tsconfig.build.json; then
  STATUS=$?
  error "Compile failed with code: ${STATUS}"
  cleanup
  exit ${STATUS}
fi

log "Copying ${PACKAGENAME} files..."
rsync --quiet --update \
  -a "$TEMP_DIR/"* package.json package-lock.json \
  build

if [ "$1" = "development" ]; then
  log "Skip copying dependencies..."
else
  log "Copying dependencies..."
  pushd build > /dev/null
  npm ci --production >/dev/null 2>&1
  popd > /dev/null
fi

cleanup
success "Build ${PACKAGENAME} complete"
