#!/usr/bin/env bash
# Remote installer for corellium-buddy. Run this LOCALLY (from the repo root).
# It stages the source files, ships them to the appliance over SSH, and runs
# the on-box install.sh there as root.
#
#   ./install-remote.sh                  # full install to ssh host "corellium"
#   ./install-remote.sh myhost           # full install to a different ssh host
#   ./install-remote.sh corellium --hooks-only   # re-apply nginx + index.html hooks only
#
# The ssh host is expected to log in as root (the "corellium" host in ~/.ssh/config
# is root@10.60.1.254), so no sudo is used.
set -euo pipefail

HOST="${1:-corellium}"
# Anything after the host is forwarded verbatim to the on-box install.sh.
shift || true
INSTALL_ARGS=("$@")

SRC="$(cd "$(dirname "$0")" && pwd)"
REMOTE_STAGE="/tmp/corellium-buddy-stage"

log() { echo "[buddy-remote] $*"; }

# Files install.sh reads from alongside itself. Only what's needed — not the
# whole disarm/ dir (it ships many large unused binaries).
FILES=(
  install.sh
  corellium-buddy.service
  corellium-mcp.service
  ensure-mcp-config.mjs
  server.mjs
  .nvmrc
  VERSION
  mcp-test-server.mjs
  mcp-servers.example.json
  disarm-mcp-server.mjs
  ipa-repo-mcp-server.mjs
  ipa-repo-mcp.service
)
DIRS=(
  lib
  public
  corellium-mcp
)
# install.sh copies this single binary if present (appliance is aarch64 Linux).
DISARM_BIN="disarm/binaries/disarm.linux.aarch64"

cd "$SRC"

# Build the tar member list, skipping anything that's missing so we never abort
# on an optional file.
MEMBERS=()
for f in "${FILES[@]}"; do
  if [[ -e "$f" ]]; then MEMBERS+=("$f"); else log "skip (missing): $f"; fi
done
for d in "${DIRS[@]}"; do
  if [[ -d "$d" ]]; then MEMBERS+=("$d"); else log "skip (missing dir): $d"; fi
done
if [[ -f "$DISARM_BIN" ]]; then
  # install.sh looks for disarm/binaries/disarm.linux.aarch64 under SRC, so
  # preserve that path inside the staging dir.
  MEMBERS+=("$DISARM_BIN")
else
  log "skip (missing): $DISARM_BIN (disarm MCP stays disabled — expected)"
fi

log "target host: $HOST"
log "staging ${#MEMBERS[@]} paths -> $HOST:$REMOTE_STAGE"

# Recreate a clean staging dir, stream the bundle over, extract, then run the
# on-box installer in one ssh session.
ssh "$HOST" "rm -rf '$REMOTE_STAGE' && mkdir -p '$REMOTE_STAGE'"
tar \
  --exclude='corellium-mcp/.git' \
  --exclude='corellium-mcp/node_modules' \
  --exclude='corellium-mcp/dist' \
  --exclude='corellium-mcp/build' \
  --exclude='corellium-mcp/output' \
  --exclude='corellium-mcp/coverage' \
  -czf - "${MEMBERS[@]}" | ssh "$HOST" "tar xzf - -C '$REMOTE_STAGE'"

log "running install.sh on $HOST ${INSTALL_ARGS[*]:-}"
ssh -t "$HOST" "cd '$REMOTE_STAGE' && chmod +x install.sh && ./install.sh ${INSTALL_ARGS[*]:-}"

log "done. open a /devices/<id> page on the appliance and click [ ◕‿◕ ] or type /buddy"
