# Corellium MCP

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that exposes **72 tools** for AI agents to manage Corellium virtual mobile devices, run MATRIX security assessments, and administer platform resources.

## Table of Contents

- [Overview](#overview)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Running the Server](#running-the-server)
  - [stdio Mode (local)](#stdio-mode-local)
  - [HTTP Mode (hosted)](#http-mode-hosted)
  - [Docker](#docker)
- [Connecting an AI Client](#connecting-an-ai-client)
  - [Claude Desktop](#claude-desktop)
  - [HTTP Clients](#http-clients)
- [Tool Reference](#tool-reference)
  - [Workflow Helper](#workflow-helper)
  - [Projects](#projects)
  - [Devices](#devices)
  - [Device Lifecycle](#device-lifecycle)
  - [Device Interaction](#device-interaction)
  - [Apps](#apps)
  - [Snapshots](#snapshots)
  - [Network Monitoring](#network-monitoring)
  - [Console & Debugging](#console--debugging)
  - [System & Configuration](#system--configuration)
  - [Device Files](#device-files)
  - [iOS Profiles](#ios-profiles)
  - [Images](#images)
  - [MATRIX Assessments](#matrix-assessments)
  - [Supported Devices & Firmware](#supported-devices--firmware)
  - [Admin](#admin)
- [MATRIX Assessment Workflow](#matrix-assessment-workflow)
- [Architecture](#architecture)
- [Development](#development)
- [Deployment](#deployment)
- [Compatibility](#compatibility)
- [Known Limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

---

## Overview

Corellium MCP bridges AI agents and the [Corellium](https://corellium.com) platform. Agents can:

- Provision and manage virtual iOS and Android devices
- Install and interact with apps
- Run automated MATRIX mobile application security tests (MAST)
- Capture screenshots, network traffic (PCAP), console logs, and kernel panics
- Manage snapshots, profiles, users, teams, and roles

The server supports two transports:

| Transport | Use case |
|-----------|----------|
| **stdio** | Local development; single-user; used by Claude Desktop and similar clients |
| **HTTP (StreamableHTTP + SSE)** | Multi-user hosted deployment; sits behind a reverse proxy |

---

## Prerequisites

- **Node.js >= 22**
- A Corellium account with API access
- A valid Corellium API key

---

## Installation

```bash
git clone https://github.com/corellium/corellium-mcp.git
cd corellium-mcp
npm install
npm run build
```

### The @corellium/sdk dependency

Tools call the Corellium API through `@corellium/sdk`, the official TypeScript client generated from the Corellium OpenAPI specification.

The dependency is pinned exactly; to pick up API changes:

```bash
npm install --save-exact @corellium/sdk@<new version>
npm run typecheck   # surfaces any breaking type changes — no manual schema edits needed
```

The `@modelcontextprotocol/sdk` dependency determines the MCP protocol revision the server negotiates; bump it with `npm update @modelcontextprotocol/sdk` and re-run the test suite.

---

## Configuration

All configuration is via environment variables.

| Variable | Required | Default | Description |
|---|---|---|---|
| `CORELLIUM_API_KEY` | Yes (stdio) | — | Bearer token for Corellium API authentication |
| `CORELLIUM_API_HOST` | Yes (stdio) | — | Base URL of your Corellium instance (e.g. `https://app.corellium.com`) |
| `MCP_PORT` | No | `3100` | TCP port for HTTP mode |
| `MCP_COORDINATOR_URL` | No | `CORELLIUM_API_HOST` | URL used for token validation in HTTP mode (defaults to nginx on `127.0.0.1:888` in controller deployments) |
| `MCP_ALLOWED_ORIGINS` | No | — | Comma-separated list of allowed CORS origins for HTTP mode |
| `MCP_BIND_HOST` | No | `127.0.0.1` | Interface to bind in HTTP mode. Set `0.0.0.0` only behind a reverse proxy or container ingress |
| `MCP_TLS_REJECT_UNAUTHORIZED` | No | (verification on) | Set to `0` to accept a self-signed coordinator certificate. Scoped to Corellium/coordinator requests only. **Do not set in production** — it disables certificate verification for those calls |
| `MCP_CONFIG_FILE` | No | `/etc/corellium/corellium-mcp.json` | Node-local JSON config written by `configure` on controller deployments. Supplies `mcpAllowedOrigins` (fallback for `MCP_ALLOWED_ORIGINS`) and the `clusterEnabled` kill switch |
| `MCP_CLUSTER_ENABLED` | No | (from config file) | Explicit override for the `clusterEnabled` kill switch: `0` forces the server off, `1` forces it on. Short-circuits the config file — for dev/tests |

> **Cluster kill switch:** In HTTP mode the server reads `clusterEnabled` from `MCP_CONFIG_FILE` **live** (mtime-cached), so a controller can enable/disable it without a restart. When disabled, `/mcp` returns `503` with a JSON-RPC error and `/health` reports `clusterEnabled: false`. A missing or malformed config file fails **open** (enabled) — a deliberate disable is written as `clusterEnabled: false`, never implied by an absent file.

> **Security note:** Never commit API keys. Use a `.env` file (excluded from version control) or a secrets manager.

> **HTTP mode restriction:** Some tools read from or write to the **server's** local filesystem via a caller-supplied path. In HTTP (multi-user) mode this would be a remote filesystem-access primitive, so they are guarded: `download-pcap`, `upload-file`, `create-image`, and `install-profile` are disabled over HTTP and return an `isError` result; `download-matrix-test-results` and `create-screenshot` still return their data inline over HTTP but skip the local-file write. Use stdio mode (local, single-user) for local-file operations.

---

## Running the Server

### stdio Mode (local)

```bash
export CORELLIUM_API_KEY=your_api_key
export CORELLIUM_API_HOST=https://app.corellium.com

# Development (hot-reload)
npm run dev

# Production
npm start
```

### HTTP Mode (hosted)

HTTP mode starts an Express server on `MCP_PORT` (default `3100`). Each authenticated request gets its own MCP session.

```bash
export MCP_PORT=3100
export MCP_COORDINATOR_URL=https://app.corellium.com

# Development
npm run dev:http

# Production
npm run start:http
```

**Endpoints:**

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Health check — returns `{ status: "ok", sessions: N }` |
| `POST` | `/mcp` | Initialize a new session or send a request to an existing session |
| `GET` | `/mcp` | Open an SSE stream for an existing session |
| `DELETE` | `/mcp` | Terminate a session |

All `/mcp` endpoints require a `Authorization: Bearer <corellium-api-key>` header. The server validates tokens against the Corellium coordinator before accepting any session.

### Docker

Build and run with the pre-configured Dockerfile (HTTP mode, port 3100):

```bash
docker build -t corellium-mcp .

docker run -p 3100:3100 \
  -e MCP_COORDINATOR_URL=https://app.corellium.com \
  corellium-mcp
```

The build compiles TypeScript to `dist/` inside the image and the container runs
`node dist/src/index.js --http` by default.

---

## Connecting an AI Client

### Claude Desktop

Add the following to your Claude Desktop MCP configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "corellium": {
      "command": "node",
      "args": ["/path/to/corellium-mcp/dist/src/index.js"],
      "env": {
        "CORELLIUM_API_KEY": "your_api_key",
        "CORELLIUM_API_HOST": "https://app.corellium.com"
      }
    }
  }
}
```

Or using `npx` (once the package is published to npm):

```json
{
  "mcpServers": {
    "corellium": {
      "command": "npx",
      "args": ["-y", "corellium-mcp"],
      "env": {
        "CORELLIUM_API_KEY": "your_api_key",
        "CORELLIUM_API_HOST": "https://app.corellium.com"
      }
    }
  }
}
```

### HTTP Clients

For HTTP mode, configure your MCP client to connect to:

```
http://<host>:3100/mcp
```

Include your Corellium API key in the `Authorization` header:

```
Authorization: Bearer <your-api-key>
```

---

## Tool Reference

### Workflow Helper

| Tool | Description |
|------|-------------|
| `matrix-assessment-help` | Returns the canonical step-by-step sequence for orchestrating a MATRIX assessment. Call this first to understand tool ordering and dependencies. |

### Projects

| Tool | Description |
|------|-------------|
| `create-project` | Create a new Corellium project |
| `list-projects` | List all projects in the account |
| `delete-project` | Delete a project by ID |
| `update-project` | Update project name or settings |
| `list-project-devices` | List all devices in a specific project |
| `get-vpn-config` | Retrieve VPN configuration for a project |

### Devices

| Tool | Description |
|------|-------------|
| `create-device` | Provision a new virtual device (iOS or Android) |
| `list-devices` | List all virtual devices in the account |
| `get-device` | Get detailed information about a specific device |
| `get-device-status` | Get the current state of a device (on/off/creating/etc.) |
| `delete-device` | Delete a virtual device |
| `update-device` | Update device name or properties |
| `list-supported-devices` | List all supported device models |
| `list-supported-firmwares` | List available firmware versions for a device model |

### Device Lifecycle

| Tool | Description |
|------|-------------|
| `start-device` | Power on a device |
| `stop-device` | Power off a device |
| `reboot-device` | Reboot a running device |
| `pause-device` | Pause a running device (freeze state) |
| `unpause-device` | Resume a paused device |

### Device Interaction

| Tool | Description |
|------|-------------|
| `unlock-device` | Unlock the device screen |
| `lock-device` | Lock the device screen |
| `send-input` | Send touch, key, or text input to a device |
| `rotate-device` | Rotate the device orientation |
| `send-message` | Send a push notification or SMS to the device |
| `create-screenshot` | Capture a screenshot of the current device screen |

### Apps

| Tool | Description |
|------|-------------|
| `upload-file` | Upload a file (IPA, APK, or other) to a device |
| `install-app` | Install a previously uploaded app |
| `list-apps` | List all installed apps and retrieve bundle IDs |
| `get-app-install-status` | Check whether the app subsystem is ready |
| `run-app` | Launch an installed app |
| `kill-app` | Force-stop a running app |
| `uninstall-app` | Uninstall an app from the device |

### Snapshots

| Tool | Description |
|------|-------------|
| `list-snapshots` | List all snapshots for a device |
| `create-snapshot` | Create a snapshot of the current device state |
| `restore-snapshot` | Restore a device to a previous snapshot |
| `delete-snapshot` | Delete a snapshot |
| `rename-snapshot` | Rename an existing snapshot |

### Network Monitoring

| Tool | Description |
|------|-------------|
| `enable-network-monitor` | Enable network traffic capture on a device |
| `disable-network-monitor` | Stop network traffic capture |
| `download-pcap` | Download the captured PCAP file |
| `enable-exposed-port` | Expose a device port to the host network |
| `disable-exposed-port` | Remove an exposed port |

### Console & Debugging

| Tool | Description |
|------|-------------|
| `get-console-log` | Retrieve the device console/serial log |
| `enable-coretrace` | Enable CoreTrace kernel instrumentation (iOS) |
| `disable-coretrace` | Disable CoreTrace |
| `enable-hypertrace` | Enable HyperTrace low-level tracing (iOS) |
| `disable-hypertrace` | Disable HyperTrace |
| `get-kernel-panics` | Retrieve kernel panic logs from the device |

### System & Configuration

| Tool | Description |
|------|-------------|
| `get-system-property` | Read an Android system property |
| `set-gpio` | Set a GPIO pin value on supported hardware models |
| `get-peripherals` | Get current peripheral state (battery, sensor values, etc.) |
| `set-peripherals` | Set peripheral values (e.g. simulate battery level, GPS) |

### Device Files

| Tool | Description |
|------|-------------|
| `get-file` | Read a file from the device filesystem |
| `write-file` | Write a file to the device filesystem |
| `delete-file` | Delete a file from the device filesystem |

### iOS Profiles

| Tool | Description |
|------|-------------|
| `list-profiles` | List installed configuration profiles on an iOS device |
| `install-profile` | Install a `.mobileconfig` profile onto a device |

### Images

| Tool | Description |
|------|-------------|
| `create-image` | Upload an image/file to Corellium (e.g. MAST wordlists) |
| `get-image-metadata` | Retrieve metadata for a previously uploaded image |

### MATRIX Assessments

| Tool | Description |
|------|-------------|
| `create-assessment` | Create a new MATRIX (MAST) security assessment for an app |
| `list-assessments` | List all MATRIX assessments for a device |
| `start-assessment-monitoring` | Start monitoring an assessment (begin data collection) |
| `stop-assessment-monitoring` | Stop monitoring (end data collection before running tests) |
| `run-matrix-test` | Execute the MATRIX security test suite on the assessment |
| `download-matrix-test-results` | Download the test results report |

### Admin

| Tool | Description |
|------|-------------|
| `list-users` | List all users in the Corellium instance |
| `create-user` | Create a new user account |
| `delete-user` | Delete a user account |
| `list-teams` | List all teams |
| `list-roles` | List all available roles |
| `assign-role` | Assign a role to a user or team |

---

## MATRIX Assessment Workflow

MATRIX tools must be called in a specific order. Call `matrix-assessment-help` first — it returns the full canonical sequence with required parameters and dependency notes for each step.

```
list-devices
  → get-device-status          # ensure device is running
    → unlock-device
      → get-app-install-status # wait for app subsystem
        → upload-file          # upload IPA or APK
          → install-app
            → list-apps        # get bundle ID
              → create-image   # (optional) upload wordlist
                → create-assessment
                  → list-assessments    # get assessment ID
                    → start-assessment-monitoring
                      → stop-assessment-monitoring
                        → run-matrix-test
                          → download-matrix-test-results
```

---

## Architecture

```
src/
├── index.ts              # Entry point: creates McpServer, registers all tools, selects transport
├── config.ts             # Environment variable config
├── client.ts             # Corellium SDK client factory (cached per token+host)
├── auth/
│   └── tokenVerifier.ts  # Validates Bearer tokens via Corellium coordinator
├── transports/
│   └── http.ts           # Express + StreamableHTTP transport (HTTP mode)
├── models/
│   └── SupportedDevice.ts
└── tools/
    ├── index.ts          # Re-exports all register*Tool functions
    ├── helper.ts         # matrix-assessment-help tool + canonical workflow sequence
    └── *.ts              # One file per tool
```

### API Integration

Every tool calls the Corellium API through a single client: `@corellium/sdk`, the official TypeScript client generated from the Corellium OpenAPI specification. There are no raw HTTP calls.

- `getClientFromExtra(extra)` (`src/utils/getClientFromExtra.ts`) resolves the auth context — the per-request Bearer token in HTTP mode, or `CORELLIUM_API_KEY` in stdio mode — and returns a `CorelliumClient` cached per token+host hash with a 5-minute TTL (`src/client.ts`).
- Tools call the top-level SDK facade with a single request object, e.g. `client.instances.get({ instanceId })`, `client.projects.list({ limit, offset })`, `client.matrix.assessments.list({ ... })`.
- Responses and errors are shaped by `src/utils/toolResult.ts`: `toolSuccess` returns JSON text content (capped in size); `toolError` returns MCP content with `isError: true`, and for HTTP failures includes the `status` and response `details`.
- Coordinator/API requests go through a single `fetch` wrapper (`src/utils/tls.ts`) that applies a default request timeout and, when `MCP_TLS_REJECT_UNAUTHORIZED=0`, scopes self-signed-certificate acceptance to Corellium calls only (never the whole process).

### Transport Modes

**stdio** — Default. Reads/writes JSON-RPC over stdin/stdout. Requires `CORELLIUM_API_KEY` and `CORELLIUM_API_HOST` at startup. Suitable for local use with Claude Desktop or similar clients.

**HTTP** — Started with `--http` flag. Runs an Express server with StreamableHTTP + SSE. Each session is isolated (`McpServer` instance per session). Tokens are validated per-request via the Corellium coordinator. Suitable for hosted/multi-user deployment.

---

## Development

```bash
npm run dev          # Run with tsx hot-reload (stdio mode)
npm run dev:http     # Run with tsx hot-reload (HTTP mode)
npm run build        # Compile TypeScript → dist/
npm run typecheck    # Type-check without emitting
npm run test         # Run unit tests (vitest)
npm run lint         # Lint src/ with Biome
npm run lint:fix     # Auto-fix lint issues in src/
npm run format       # Format src/ with Biome
npm run format:check # Check src/ formatting without writing
```

Biome is configured in `biome.json` and scoped to `src/`; it never touches build output in `dist/`.

**Adding a new tool:**

1. Create `src/tools/myTool.ts` and export `registerMyTool(server: McpServer)`
2. Use `server.registerTool(toolName, { title, description, inputSchema }, handler)` with a Zod schema for `inputSchema`
3. Call the API through the SDK: `const client = getClientFromExtra(extra)` then `await client.<namespace>.<method>({ ... })`
4. Return `toolSuccess(result)` from the handler; on error, return `toolError(error)` (from `src/utils/toolResult.ts`) — do not throw
5. Add `export { registerMyTool }` to `src/tools/index.ts`
6. Call `tools.registerMyTool(server)` in `src/index.ts`

**Conventions:**
- Tool names: kebab-case (e.g. `create-device`)
- Tool descriptions: plain prose; cross-reference related tools by name where it helps an agent sequence calls
- Annotations: set `readOnlyHint: true` on list/get tools; `destructiveHint`/`idempotentHint` on mutating tools; `openWorldHint: false` throughout
- Logging: use `console.error` only — stdout is reserved for MCP protocol messages
- Linting/formatting: Biome (not ESLint/Prettier), scoped to `src/`

---

## Deployment

On a Corellium cluster this ships as the `corellium-mcp` Debian package, installed on the controller node.

### Building the package

```bash
npm run build:pkg     # compile into ./build (the tree the deb installs)
npm run build:deb     # build the .debs into ./output/debs (uses debian/Dockerfile)
```

Two binary packages come out of one build, matching `corellium-coordinator` and `c3po`:

| Package | Contents |
|---|---|
| `corellium-mcp` | compiled tree, `node_modules`, launcher shim, systemd unit |
| `corellium-mcp-source-maps` | our `*.js.map` / `*.d.ts.map`, installed into the same directory |

A `.js.map` embeds the original TypeScript in its `sourcesContent` field, so shipping maps separately keeps our source off controllers that don't need it. The source-maps package declares `Depends: corellium-mcp (= ${binary:Version})`, so it can only be installed against the exact build it came from — a mismatched pair would point at the wrong lines. Install it when you need readable stack traces for support debugging. Third-party maps under `node_modules` stay in the main package; they expose no Corellium source.

`dh_install` has no exclude syntax, so both `debian/*.install` files are **executable bash scripts** — debhelper runs them and uses stdout as the install list. They pipe `find` through `debian/find2install.sh`, which groups files by destination directory. Keep the exec bit (`chmod 755`) on all three or debhelper will treat them as literal file lists and the split silently collapses.

The main package installs the compiled tree to `/usr/share/corellium/corellium-mcp`, a launcher shim to `/usr/local/bin/corellium-mcp`, and the `corellium-mcp.service` unit. The shim invokes `crlm-node` — the versioned Node binary the cluster pins — rather than `/usr/bin/node`, which is what the `${crlm-node-version}` dependency in `debian/control` guarantees is present.

### systemd

`debian/corellium-mcp.service` runs the server in HTTP mode on `127.0.0.1:3100` and depends on `corellium-coordinator.service`. `dh_installsystemd` enables and starts it, so no manual `systemctl` steps are needed after `apt install`.

Local overrides go in `/etc/corellium/corellium-mcp.env`, which the unit reads optionally (`EnvironmentFile=-`).

### nginx (reverse proxy)

nginx configuration is **not** shipped by this package — it belongs to the `corellium-configuration` repo, which owns `/etc/nginx/sites-available/*` on a cluster. `configure/mcp.ts` writes `corellium-mcp.conf` from `configure/templates/corellium-mcp.conf.handlebars`, symlinks it into `sites-enabled/`, and reloads nginx.

That site is a standalone `server {}` block terminating TLS on **port 3101** and proxying to `127.0.0.1:3100`:

| Route | Purpose |
|---|---|
| `POST /mcp` | JSON-RPC request, or session initialize |
| `GET /mcp` | SSE stream (`proxy_buffering off`) |
| `DELETE /mcp` | Session teardown |
| `GET /health` | Liveness probe, unauthenticated |

Port 3101 is external, so cluster firewall/security-group rules must allow it.

### Environment (HTTP mode)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MCP_PORT` | `3100` |
| `MCP_COORDINATOR_URL` | `http://127.0.0.1:888` — nginx's localhost-only plain-HTTP listener, which routes `/api/v1/*` exactly as the public `:443` listener does |
| `MCP_BIND_HOST` | `0.0.0.0` (behind the controller reverse proxy) |
| `MCP_ALLOWED_ORIGINS` | Comma-separated allowed CORS origins (optional) |

> In controller deployments, `CORELLIUM_API_KEY` and `CORELLIUM_API_HOST` are **not** required at startup — each request's Bearer token is validated dynamically against the coordinator.

---

## Compatibility

- **MCP protocol revision:** negotiated by the bundled `@modelcontextprotocol/sdk` (currently supports up to `2025-11-25`, negotiating the highest revision the client offers). The server implements the `tools` capability with `listChanged`; it does not implement `resources`, `prompts`, `logging`, `sampling`, cancellation, or progress.
- **Transports:** stdio and StreamableHTTP (with SSE). Verified against the MCP Inspector and stdio MCP clients such as Claude Desktop.
- **Runtime:** Node.js >= 22.

---

## Known Limitations

- **stdio-only filesystem tools.** `download-pcap`, `upload-file`, `create-image`, and `install-profile` operate on the server's local filesystem and are disabled over HTTP; `download-matrix-test-results` and `create-screenshot` skip their local-file write over HTTP but still return their data inline (see the Configuration note). Use stdio mode for local-file operations.
- **iOS-only tools on Android devices.** `install-profile`, `list-profiles`, `enable-hypertrace`/`disable-hypertrace`, and `lock-device`/`unlock-device` may return an error such as `Unimplemented type/operation` on Android instances — the underlying operation is not supported by that platform.
- **No structured output schemas.** Tools return JSON-encoded text content; `outputSchema`/`structuredContent` are not yet declared. Large text responses (e.g. `get-console-log`, `get-file`) are truncated at ~1 MB with a marker.
- **Pagination.** List tools return the API's paginated envelope (`{ results, count, total, limit, offset, hasMore }`). Pass `limit`/`offset` to page through large result sets.

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| HTTP request returns `401` with `WWW-Authenticate` | Missing or invalid Bearer token — supply a valid Corellium API key in the `Authorization` header. |
| HTTP request returns `403 Origin not allowed` | A browser `Origin` header is not in `MCP_ALLOWED_ORIGINS`. Add the origin, or call from a non-browser client (which sends no `Origin`). |
| HTTP request returns `404 Session not found` | The `Mcp-Session-Id` is unknown or expired (sessions are in-memory and reset on restart) — re-initialize the session. |
| `download-pcap`/`upload-file`/`create-image`/`install-profile` return an `isError` about stdio mode | These tools are disabled over HTTP by design — run the server in stdio mode. |
| TLS/certificate errors against a self-signed coordinator | Set `MCP_TLS_REJECT_UNAUTHORIZED=0` (development only; scoped to Corellium calls). |
| A tool returns `Unimplemented type/operation` | The operation is not supported on that device platform (e.g. an iOS-only tool called on Android). |

---

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, conventions, and the tool-authoring guide, and [SECURITY.md](SECURITY.md) to report a vulnerability. Changes of note are recorded in [CHANGELOG.md](CHANGELOG.md).

---

## License

MIT — see [LICENSE](LICENSE).
