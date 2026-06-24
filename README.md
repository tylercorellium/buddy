# corellium-buddy

An in-VM ASCII AI assistant for the Corellium appliance — a `/buddy` you summon
while interacting with a virtual device. It opens a floating panel (iframe) with
a chat assistant backed by the Anthropic API and wired into the live VM: it can
read console/kernel logs, list/run apps, read & write device files, author and
place Frida hooks, attach Frida, inspect/create kernel CodeHooks, and more.

## How it works

```
Browser (cdk.corellium.net)
  SPA  --(index.html injects)-->  /buddy/embed.js   (launcher + "/buddy" hotkey)
  iframe  --same-origin-->         /buddy/           (ASCII chat UI)
                                     |  reads Corellium token from localStorage("loginv2")
                                     v
nginx  /buddy/  -->  127.0.0.1:8088  (corellium-buddy.service, node 22, user=stack)
   POST /api/chat  -->  api.anthropic.com         (per-user key, server-side)
                  -->  127.0.0.1:3000/api/v1/...  (VM tools, user's bearer token)
```

- **Per-user Anthropic key**, stored server-side in `/var/lib/corellium-buddy/keys.json`
  (0600, owned by `stack`), keyed by Corellium user id. The key is never returned
  to the browser — only `{ isSet, model }`.
- **Authorization**: every API request must carry the user's Corellium bearer
  token; the server validates it resolves to the claimed user (`GET /v1/users/{id}`)
  before doing anything. All VM actions use the user's own token, so buddy can
  never exceed that user's permissions.
- **Agency**: full-autonomous tool use (no per-action confirmation), bounded by
  the user's permissions. The system prompt asks it to confirm destructive
  actions (uninstall/kill).

## Layout

| Path | Purpose |
|------|---------|
| `server.mjs` | HTTP server (static UI + `/api/key` + `/api/chat` SSE) |
| `lib/corellium.mjs` | Corellium REST client (talks to local `:3000/api/v1`) |
| `lib/anthropic.mjs` | Streaming Messages client + tool-use loop (prompt-cached) |
| `lib/tools.mjs` | Anthropic tool schemas + dispatch |
| `lib/store.mjs` | Per-user key store |
| `lib/persona.mjs` | System prompt + ASCII avatar |
| `public/embed.js` | Loader injected into the SPA |
| `public/index.html`, `app.js`, `app.css` | Chat UI |
| `corellium-buddy.service` | systemd unit |
| `install.sh` | idempotent installer / repair |

## Install / update

From a machine with SSH access to the appliance (host alias `corellium`):

```bash
scp -r ./ corellium:/tmp/buddy-stage/
ssh corellium 'cd /tmp/buddy-stage && sudo ./install.sh'
```

`install.sh`:
1. copies files to `/usr/share/corellium/buddy`, installs + starts the service;
2. adds a `/buddy/` location to nginx `frontend.conf` (backup `*.pre-buddy.bak`);
3. injects `<script src="/buddy/embed.js">` into the frontend `client/index.html`
   (backup `*.pre-buddy.bak`);
4. `nginx -t` + reload.

## After an appliance / frontend package upgrade

Upgrades may overwrite `frontend/client/index.html` and possibly `frontend.conf`,
removing the hooks (the service itself is unaffected). Re-apply just the hooks:

```bash
ssh corellium 'sudo /usr/share/corellium/buddy_stage/install.sh --hooks-only'
# or simply re-run the full install.sh
```

## Uninstall

```bash
ssh corellium 'sudo systemctl disable --now corellium-buddy.service; \
  sudo rm -f /etc/systemd/system/corellium-buddy.service; \
  sudo systemctl daemon-reload; \
  sudo cp /etc/nginx/sites-available/frontend.conf.pre-buddy.bak /etc/nginx/sites-available/frontend.conf; \
  sudo cp /usr/share/corellium/frontend/client/index.html.pre-buddy.bak /usr/share/corellium/frontend/client/index.html; \
  sudo nginx -t && sudo systemctl reload nginx'
# (optional) remove code + secrets:
#   sudo rm -rf /usr/share/corellium/buddy /var/lib/corellium-buddy
```

## MCP servers (buddy as an MCP host)

Buddy can connect to [Model Context Protocol](https://modelcontextprotocol.io)
servers and offer their tools to Claude **alongside** the built-in Corellium
tools. Tools are namespaced `mcp__<server>__<tool>` so they never collide.

Edit `/var/lib/corellium-buddy/mcp-servers.json` (see `mcp-servers.example.json`)
and `sudo systemctl restart corellium-buddy`. Connections happen at startup in
the background — a broken/slow server is logged and skipped, never blocking boot.

```json
{
  "servers": [
    { "name": "fs", "transport": "stdio",
      "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
    { "name": "internal", "transport": "http",
      "url": "http://127.0.0.1:9000/mcp", "forwardAuth": true }
  ]
}
```

- **stdio** servers are spawned by buddy and run persistently (shared across
  users). Use `command`, `args`, `env`.
- **http** servers use Streamable HTTP (`url`, optional `headers`). Set
  `forwardAuth: true` to forward the requesting user's Corellium bearer token as
  `Authorization: Bearer <token>` (use for Corellium-aware MCP servers).
- `enabled: false` disables an entry. Check `journalctl -u corellium-buddy`
  for `[mcp] connected <name> (<n> tools)`.

`lib/mcp.mjs` implements the client (`McpHub`); `mcp-test-server.mjs` is a tiny
stdio server (`echo`, `ping`) for verifying the host.

> **Per-user-auth servers (e.g. the Corellium MCP):** a server with
> `forwardAuth: true` requires a token even to list tools, so buddy can't
> connect at startup with no user context. Buddy **defers** these until the
> first chat and connects using that user's Corellium token, then forwards each
> user's token on every tool call. Tools are listed once and reused.

### Bundled Corellium MCP server

The official `corellium-mcp` server is installed at
`/usr/share/corellium/corellium-mcp` and run in **HTTP mode** by
`corellium-mcp.service` (port 3100). buddy connects to it per-user:

```jsonc
// /var/lib/corellium-buddy/mcp-servers.json
{ "name": "corellium", "transport": "http",
  "url": "http://127.0.0.1:3100/mcp", "forwardAuth": true, "enabled": true }
```

Build / update it (Node 22 via nvm, since system `node` is v12):

```bash
cd /usr/share/corellium/corellium-mcp
echo 22 > .nvmrc
NODE_VERSION=22 /usr/share/corellium/nvm/nvm-exec npm ci
NODE_VERSION=22 /usr/share/corellium/nvm/nvm-exec npm run build
sudo systemctl restart corellium-mcp
curl -s http://127.0.0.1:3100/health   # {"status":"ok",...}
```

Service env (in `corellium-mcp.service`): `MCP_PORT=3100`,
`CORELLIUM_API_HOST=http://127.0.0.1:3000`,
`MCP_COORDINATOR_URL=http://127.0.0.1:3000` (the local frontend proxy → coordinator).
Each `/mcp` request authenticates with the caller's bearer token, validated
against `…/api/v1/projects`; tools then act as that user.

### Bundled disarm MCP server

`disarm-mcp-server.mjs` is a zero-dependency stdio MCP server that exposes
[J's `disarm`](http://NewOSXBook.com/tools/disarm.html) ARM64 disassembler so
buddy can *understand* binaries it pulls off a device (Mach-O / ELF / PE).
`install.sh` copies it to `/usr/share/corellium/buddy/` along with the native
`disarm.linux.aarch64` binary (as `disarm-bin`) and creates a scratch dir at
`/var/lib/corellium-buddy/disarm-work`. Enable it in `mcp-servers.json`:

```jsonc
{ "name": "disarm", "transport": "stdio",
  "command": "/usr/bin/crlm-node",
  "args": ["/usr/share/corellium/buddy/disarm-mcp-server.mjs"],
  "env": { "DISARM_BIN": "/usr/share/corellium/buddy/disarm-bin",
           "DISARM_WORK_DIRS": "/var/lib/corellium-buddy/disarm-work:/tmp" },
  "enabled": true }
```

Workflow: buddy stages a device binary into a work dir with its file tools, then
calls these tools (all paths are sandboxed to `DISARM_WORK_DIRS`):

| Tool | What it does |
|------|--------------|
| `decode_instruction` | Decode hex opcode word(s) → ARM64 (no file); `verbose` adds alt views + feature tags |
| `file_info` | Type, format, OS, arch, regions, entry, UUID (`-i`/`-I`) |
| `list_regions` | Segments/sections with offsets, vaddrs, sizes (`-l`/`-L`) |
| `list_symbols` | nm-style symbols, with substring filter + pagination (`-S`) |
| `disassemble` | A **bounded** offset/address range or named region; quick mode by default |
| `find_gadgets` | ROP/JOP gadgets matching a mnemonic sequence (`-g`) |
| `find` | Locate a string or byte pattern → offset + region (`-f`) |
| `xrefs` | Callers/accessors of a symbol or address (`--refs`) |
| `code_signature` | Mach-O Code Directory, flags, CDHash, certs (`--signature`) |
| `entitlements` | Mach-O entitlements (`-r entitlements`) |
| `extract` | Write a region's bytes to `<source>.<region>` in the work dir (`-e`) |
| `analyze` | Build a companion file so later calls are fast (`--analyze`) |

Design notes / limits (the host caps each call at ~30 s and truncates output at
~16 KB, see `lib/mcp.mjs`): tools default to `-q` quick mode, force a range or
region on `disassemble`, and cap output (`DISARM_MAX_LINES` / `DISARM_MAX_BYTES`,
`DISARM_TIMEOUT_MS`). Very large targets (full kernelcaches) should be
range-narrowed or pre-`analyze`d on the appliance CLI. In-place patching (`-P`)
is **not** exposed by default — set `DISARM_ALLOW_PATCH=1` to add a destructive
`patch` tool.

### Bundled IPA-repo MCP server

`ipa-repo-mcp-server.mjs` is a zero-dependency **HTTP** MCP server that lets
buddy fetch decrypted iOS apps from a remote REST repository
([ipas.tfp0labs.com](https://ipas.tfp0labs.com) by default) and install them
onto the device the user is viewing. `install.sh` copies it to
`/usr/share/corellium/buddy/`, installs (disabled) the `ipa-repo-mcp.service`
unit, and creates the IPA cache dir `/var/lib/corellium-buddy/ipa-cache`.

It runs in HTTP mode (port 3200) so buddy's host can **forward the caller's
Corellium token** (`forwardAuth`); the repo API key is the server's own
(`IPA_REPO_API_KEY`, set in the unit — never committed). The repo key authorizes
the catalog/download; the forwarded user token authorizes the upload + install
against the local `/api/v1` proxy. Enable it in `mcp-servers.json`:

```jsonc
{ "name": "ipa-repo", "transport": "http",
  "url": "http://127.0.0.1:3200/mcp", "forwardAuth": true, "enabled": true }
```

Set the repo key and start the service:

```sh
sudo systemctl edit ipa-repo-mcp      # add: [Service]\nEnvironment=IPA_REPO_API_KEY=ipa_live_xxx
sudo systemctl enable --now ipa-repo-mcp
```

| Tool | What it does |
|------|--------------|
| `account_info` | Repo account: membership tier + remaining app-request quota (`/v1/me`) |
| `search_apps` | Search the catalog → appId, bundleId, title, developer, latest version |
| `list_app_versions` | Versions for an appId (newest first) with size, min iOS, signed, sha256 |
| `list_requests` | List app-decryption requests you've submitted, with status |
| `request_app` | Request the repo fetch + decrypt an app not yet in the catalog (uses quota) |
| `download_ipa` | Download an IPA into the appliance cache (async **job**); verifies sha256 |
| `install_app` | Download (or reuse) → upload to device → install (async **job**) |
| `job_status` | Poll a `download_ipa` / `install_app` job (`running`/`done`/`error`) |
| `install_status` | App-subsystem readiness + installed-app list; confirm a bundleId |

Because the repo's IPAs are large (100s of MB) and the host aborts any tool call
over ~30 s, `download_ipa` / `install_app` run in the **background** and return a
`jobId` immediately — buddy polls `job_status` until `done`, then `install_status`
to confirm the bundle appears on the device. Cap downloads with `IPA_MAX_BYTES`.

## Configuration (service env, set in the unit)

| Var | Default | Meaning |
|-----|---------|---------|
| `BUDDY_PORT` | `8088` | listen port (localhost only) |
| `BUDDY_HOST` | `127.0.0.1` | listen host |
| `BUDDY_STATE_DIR` | `/var/lib/corellium-buddy` | key store dir |
| `BUDDY_API_BASE` | `http://127.0.0.1:3000/api/v1` | Corellium API base |

Default model `claude-sonnet-4-6`; users can pick `claude-opus-4-8` or
`claude-haiku-4-5` in the settings pane.
