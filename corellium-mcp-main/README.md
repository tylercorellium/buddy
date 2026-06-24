# Corellium MCP

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that exposes **70+ tools** for AI agents to manage Corellium virtual mobile devices, run MATRIX security assessments, and administer platform resources.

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

---

## Configuration

All configuration is via environment variables.

| Variable | Required | Default | Description |
|---|---|---|---|
| `CORELLIUM_API_KEY` | Yes (stdio) | — | Bearer token for Corellium API authentication |
| `CORELLIUM_API_HOST` | Yes (stdio) | — | Base URL of your Corellium instance (e.g. `https://app.corellium.com`) |
| `MCP_PORT` | No | `3100` | TCP port for HTTP mode |
| `MCP_COORDINATOR_URL` | No | `CORELLIUM_API_HOST` | URL used for token validation in HTTP mode (defaults to coordinator on `localhost:1111` in controller deployments) |
| `MCP_ALLOWED_ORIGINS` | No | — | Comma-separated list of allowed CORS origins for HTTP mode |

> **Security note:** Never commit API keys. Use a `.env` file (excluded from version control) or a secrets manager.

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

The container runs `node dist/index.js --http` by default.

---

## Connecting an AI Client

### Claude Desktop

Add the following to your Claude Desktop MCP configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "corellium": {
      "command": "node",
      "args": ["/path/to/corellium-mcp/dist/index.js"],
      "env": {
        "CORELLIUM_API_KEY": "your_api_key",
        "CORELLIUM_API_HOST": "https://app.corellium.com"
      }
    }
  }
}
```

Or using `npx` (after publishing to npm):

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
| `enable-core-trace` | Enable CoreTrace kernel instrumentation (iOS) |
| `disable-core-trace` | Disable CoreTrace |
| `enable-hyper-trace` | Enable HyperTrace low-level tracing |
| `disable-hyper-trace` | Disable HyperTrace |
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
├── client.ts             # Corellium SDK singleton client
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

The server uses two approaches to call the Corellium API:

- **Corellium TypeScript SDK** (`corellium-typescript`): Used for devices, projects, apps, and most standard operations. A singleton client is initialized once using `CORELLIUM_API_KEY` + `CORELLIUM_API_HOST`.
- **Direct HTTP via Axios**: Used for MATRIX assessment endpoints and file uploads not covered by the SDK. Requests hit `${CORELLIUM_API_HOST}/api/v1/...` with `Authorization: Bearer` headers.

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
npm run lint         # Lint with Biome
npm run lint:fix     # Auto-fix lint issues
npm run format       # Format with Biome
```

**Adding a new tool:**

1. Create `src/tools/myTool.ts` and export `registerMyTool(server: McpServer)`
2. Use `server.registerTool(toolName, { title, description, inputSchema }, handler)` with a Zod schema for `inputSchema`
3. Return `{ content: [{ type: 'text', text: JSON.stringify(result) }] }` from the handler
4. On error, return `{ content: [{ type: 'text', text: JSON.stringify({ error }) }] }` — do not throw
5. Add `export { registerMyTool }` to `src/tools/index.ts`
6. Call `tools.registerMyTool(server)` in `src/index.ts`

**Conventions:**
- Tool names: kebab-case (e.g. `create-device`)
- Tool descriptions: include an `# Agent Notes` section with cross-references to related tools
- Logging: use `console.error` only — stdout is reserved for MCP protocol messages
- Linting/formatting: Biome (not ESLint/Prettier)

---

## Deployment

### systemd (controller-hosted)

A systemd unit file is provided in `deploy/corellium-mcp.service` for hosting alongside the Corellium controller. It runs in HTTP mode and depends on `corellium-coordinator.service`.

```bash
# Copy service file
sudo cp deploy/corellium-mcp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now corellium-mcp
```

### HAProxy (reverse proxy)

A HAProxy snippet is provided in `deploy/haproxy-snippet.cfg` to route `/mcp` traffic to the MCP server. It sets a 300-second server timeout to support SSE streaming connections.

```haproxy
acl is_mcp path_beg /mcp
use_backend corellium_mcp if is_mcp

backend corellium_mcp
    option http-server-close
    option forwardfor
    timeout connect 5s
    timeout server 300s
    server mcp_local 127.0.0.1:3100 check
```

### Environment (HTTP mode)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MCP_PORT` | `3100` |
| `MCP_COORDINATOR_URL` | Internal coordinator URL (e.g. `http://localhost:1111`) |
| `MCP_ALLOWED_ORIGINS` | Comma-separated allowed CORS origins (optional) |

> In controller deployments, `CORELLIUM_API_KEY` and `CORELLIUM_API_HOST` are **not** required at startup — each request's Bearer token is validated dynamically against the coordinator.

---

## License

MIT
