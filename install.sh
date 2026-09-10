#!/usr/bin/env bash
# Idempotent installer/repair for corellium-buddy. Run as root ON the appliance.
#
#   ./install.sh                 # full install (service + nginx + index.html)
#   ./install.sh --hooks-only    # re-apply only the nginx + index.html hooks
#                                # (use after an appliance package upgrade)
set -euo pipefail

DEST=/usr/share/corellium/buddy
NGINX_CONF=/etc/nginx/sites-available/frontend.conf
INDEX_HTML=/usr/share/corellium/frontend/client/index.html
UNIT=/etc/systemd/system/corellium-buddy.service
MCP_DEST=/usr/share/corellium/corellium-mcp
MCP_UNIT=/etc/systemd/system/corellium-mcp.service
MCP_CONFIG=/var/lib/corellium-buddy/mcp-servers.json
MARKER="# corellium-buddy"
SCRIPT_TAG='    <script type="module" src="/buddy/embed.js"></script>'

HOOKS_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --hooks-only) HOOKS_ONLY=1 ;;
  esac
done

log() { echo "[buddy] $*"; }

install_service() {
  log "installing service files to $DEST"
  install -d -o stack -g stack "$DEST" "$DEST/lib" "$DEST/public"
  # Files are expected next to this script (copied via scp into a staging dir).
  local SRC; SRC="$(cd "$(dirname "$0")" && pwd)"
  local NODE_ACTUAL
  NODE_ACTUAL="$(cd "$SRC" && /usr/bin/crlm-node -p 'process.versions.node')"
  [[ "$NODE_ACTUAL" == "22.14.0" ]] || {
    log "Buddy requires Node 22.14.0 (crlm-node selected $NODE_ACTUAL)"
    return 1
  }
  (cd "$SRC" && /usr/bin/crlm-node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(':memory:'); db.close()") || {
    log "Buddy requires node:sqlite DatabaseSync support"
    return 1
  }
  cp "$SRC/server.mjs" "$DEST/"
  cp "$SRC/.nvmrc" "$DEST/"
  cp "$SRC/VERSION" "$DEST/" 2>/dev/null || true
  cp "$SRC"/lib/*.mjs "$DEST/lib/"
  # Copy lib subdirectories (e.g. methodologies/).
  for d in "$SRC"/lib/*/; do
    [[ -d "$d" ]] || continue
    dname="$(basename "$d")"
    install -d -o stack -g stack "$DEST/lib/$dname"
    cp "$d"* "$DEST/lib/$dname/"
  done
  cp "$SRC"/public/* "$DEST/public/"
  cp "$SRC/mcp-test-server.mjs" "$DEST/" 2>/dev/null || true
  cp "$SRC/mcp-servers.example.json" "$DEST/" 2>/dev/null || true
  # disarm MCP server + its native binary (appliance is aarch64 Linux).
  cp "$SRC/disarm-mcp-server.mjs" "$DEST/" 2>/dev/null || true
  if [[ -f "$SRC/disarm/binaries/disarm.linux.aarch64" ]]; then
    cp "$SRC/disarm/binaries/disarm.linux.aarch64" "$DEST/disarm-bin"
    chmod 755 "$DEST/disarm-bin"
  fi
  # IPA-repo MCP server (HTTP). Shipped disabled; enable it after setting
  # IPA_REPO_API_KEY (systemctl edit ipa-repo-mcp) and flipping its
  # mcp-servers.json entry to "enabled": true.
  cp "$SRC/ipa-repo-mcp-server.mjs" "$DEST/" 2>/dev/null || true
  chown -R stack:stack "$DEST"

  # Scratch dir buddy stages device binaries into for disarm to read.
  install -d -o stack -g stack /var/lib/corellium-buddy/disarm-work
  # Cache dir for downloaded IPAs (ipa-repo MCP server).
  install -d -o stack -g stack /var/lib/corellium-buddy/ipa-cache

  install -d -o stack -g stack /var/lib/corellium-buddy
  chmod 700 /var/lib/corellium-buddy
  log "installing Corellium MCP server to $MCP_DEST"
  [[ -d "$SRC/corellium-mcp" ]] || { log "missing $SRC/corellium-mcp"; return 1; }
  local MCP_STAGE
  MCP_STAGE="$(mktemp -d /usr/share/corellium/corellium-mcp.install.XXXXXX)"
  cp -a "$SRC/corellium-mcp/." "$MCP_STAGE/"
  rm -rf "$MCP_STAGE/.git" "$MCP_STAGE/node_modules" "$MCP_STAGE/dist" \
    "$MCP_STAGE/build" "$MCP_STAGE/output" "$MCP_STAGE/coverage"
  (
    cd "$MCP_STAGE"
    # @corellium/sdk is private, so npm uses the root installer account's
    # registry credentials. Ownership returns to the service account below.
    NODE_VERSION=22 /usr/share/corellium/nvm/nvm-exec npm ci
    NODE_VERSION=22 /usr/share/corellium/nvm/nvm-exec npm run build
  ) || { rm -rf "$MCP_STAGE"; return 1; }
  chown -R stack:stack "$MCP_STAGE"
  rm -rf "$MCP_DEST"
  mv "$MCP_STAGE" "$MCP_DEST"

  cp "$SRC/ensure-mcp-config.mjs" "$DEST/"
  chown stack:stack "$DEST/ensure-mcp-config.mjs"
  chmod 700 "$DEST/ensure-mcp-config.mjs"
  /usr/bin/crlm-node "$DEST/ensure-mcp-config.mjs" "$MCP_CONFIG"
  chown stack:stack "$MCP_CONFIG"
  chmod 600 "$MCP_CONFIG"

  cp "$SRC/corellium-buddy.service" "$UNIT"
  cp "$SRC/corellium-mcp.service" "$MCP_UNIT"
  # IPA-repo MCP unit: install but do NOT enable/start — it needs IPA_REPO_API_KEY
  # set first (systemctl edit ipa-repo-mcp). Admin enables it explicitly.
  cp "$SRC/ipa-repo-mcp.service" /etc/systemd/system/ipa-repo-mcp.service 2>/dev/null || true
  systemctl daemon-reload
  systemctl enable corellium-mcp.service
  systemctl restart corellium-mcp.service
  for _ in {1..20}; do
    if /usr/bin/curl -fsS http://127.0.0.1:3100/health >/dev/null; then break; fi
    sleep 0.5
  done
  /usr/bin/curl -fsS http://127.0.0.1:3100/health >/dev/null
  log "Corellium MCP status: $(systemctl is-active corellium-mcp.service)"
  systemctl enable corellium-buddy.service
  systemctl restart corellium-buddy.service
  log "service status: $(systemctl is-active corellium-buddy.service)"
}

hook_nginx() {
  if grep -q "$MARKER" "$NGINX_CONF"; then
    log "nginx hook already present"
    return
  fi
  cp -n "$NGINX_CONF" "$NGINX_CONF.pre-buddy.bak" || true
  log "adding /buddy/ location to nginx (backup: $NGINX_CONF.pre-buddy.bak)"
  # Insert the buddy location block immediately before the first 'location /static/'.
  awk -v marker="$MARKER" '
    !done && /location \/static\/ \{/ {
      print "    " marker " BEGIN";
      print "    location /buddy/ {";
      print "        proxy_pass http://127.0.0.1:8088/;";
      print "        proxy_http_version 1.1;";
      print "        proxy_set_header Host $host;";
      print "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;";
      print "        proxy_buffering off;";
      print "        proxy_read_timeout 3600s;";
      print "    }";
      print "    " marker " END";
      print "";
      done=1;
    }
    { print }
  ' "$NGINX_CONF" > "$NGINX_CONF.tmp"
  mv "$NGINX_CONF.tmp" "$NGINX_CONF"
}

hook_index() {
  if grep -q "/buddy/embed.js" "$INDEX_HTML"; then
    log "index.html hook already present"
    return
  fi
  cp -n "$INDEX_HTML" "$INDEX_HTML.pre-buddy.bak" || true
  log "injecting embed.js into index.html (backup: $INDEX_HTML.pre-buddy.bak)"
  # Insert the script tag just before </head>.
  awk -v tag="$SCRIPT_TAG" '
    /<\/head>/ && !done { print tag; done=1 }
    { print }
  ' "$INDEX_HTML" > "$INDEX_HTML.tmp"
  mv "$INDEX_HTML.tmp" "$INDEX_HTML"
  # Drop stale precompressed copies so nothing serves an un-injected variant.
  rm -f "$INDEX_HTML.gz" "$INDEX_HTML.br" 2>/dev/null || true
}

reload_nginx() {
  log "testing nginx config"
  nginx -t
  systemctl reload nginx
  log "nginx reloaded"
}

if [[ "$HOOKS_ONLY" -eq 0 ]]; then
  install_service
fi
hook_nginx
hook_index
reload_nginx
log "done. open a /devices/<id> page and click [ ◕‿◕ ] or type /buddy"
