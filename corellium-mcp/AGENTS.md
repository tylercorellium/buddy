# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Corellium MCP is a Model Context Protocol (MCP) server that exposes 72 tools for AI agents to manage Corellium mobile device emulation and run MATRIX security assessments. It supports two transports: stdio (local, single user) and StreamableHTTP (hosted, per-request Bearer auth), both via the `@modelcontextprotocol/sdk`.

## Commands

```bash
npm run dev          # Run locally with tsx (hot-reload, stdio)
npm run dev:http     # Run locally with tsx (HTTP mode)
npm run build        # Compile TypeScript to dist/ (tests excluded via tsconfig.build.json)
npm start            # Run compiled dist/src/index.js
npm run typecheck    # Type-check without emitting
npm run test         # Unit tests (vitest)
npm run lint         # Lint src/ with Biome (config in biome.json)
npm run lint:fix     # Auto-fix lint issues in src/
npm run format       # Format src/ with Biome
```

Requires Node.js >= 22.

## Environment Variables

- `CORELLIUM_API_KEY` -- Bearer token (required in stdio mode)
- `CORELLIUM_API_HOST` -- Base URL for the Corellium instance (required in stdio mode)
- `MCP_PORT`, `MCP_BIND_HOST`, `MCP_COORDINATOR_URL`, `MCP_ALLOWED_ORIGINS`, `MCP_TLS_REJECT_UNAUTHORIZED` -- HTTP mode (see README)

## Architecture

### Entry Point & Server Setup

`src/index.ts` creates an `McpServer`, registers all tools, and connects via `StdioServerTransport` (default) or the Express-based StreamableHTTP transport in `src/transports/http.ts` (`--http`). Each tool is independently registered through a `register*Tool(server)` function.

### API access: the generated v3 SDK

All tools call the Corellium API through `@corellium/sdk`, the official TypeScript client generated from the Corellium OpenAPI specification:

- `getClientFromExtra(extra)` (`src/utils/getClientFromExtra.ts`) resolves the auth context (per-request token in HTTP mode, env vars in stdio mode) and returns a cached `CorelliumClient` (`src/client.ts`, 5-minute TTL per token hash).
- Calls use the top-level SDK facade with a single request object: `client.instances.get({ instanceId })`. The facade is version-pinned by the SDK build; do not reach into `client.v3.*`/`client.v1.*` directly.
- `getConfigFromExtra(extra)` exists for tools that need a tag `*Api` class directly (Raw response variants, e.g. non-JSON bodies like the VPN config).
- MATRIX assessment tools use `client.matrix.assessments.*`. Do not add raw HTTP calls; every tool goes through the SDK.

### Tool Registration Pattern

Every tool follows the same structure in `src/tools/`:

1. Export a `register<Name>Tool(server: McpServer)` function
2. Call `server.registerTool(toolName, { title, description, inputSchema, annotations }, handler)`
3. Input validation uses Zod schemas passed directly as `inputSchema`
4. `annotations` declares the MCP behavior hints: `readOnlyHint: true` for list/get tools; mutating tools set `destructiveHint` and `idempotentHint`; all Corellium tools are `openWorldHint: false`
5. Handler body: `const client = getClientFromExtra(extra)`, call the SDK, return `toolSuccess(result)`; on catch return `toolError(error)` (`src/utils/toolResult.ts`) — never throw
6. Re-export from `src/tools/index.ts`
7. Register in `src/index.ts`

### MATRIX Assessment Workflow

The MATRIX tools have a strict sequencing dependency. The `helper.ts` file defines `getMatrixAssessmentPromptSequence()` which returns the canonical step order. The flow is:

list-devices → get-device-status → unlock-device → get-app-install-status → upload-file → install-app → list-apps → (optional: create-image for wordlist) → create-assessment → list-assessments → start-assessment-monitoring → stop-assessment-monitoring → run-matrix-test → download-matrix-test-results

### Caching

`src/tools/listSupported.ts` caches device and firmware listings with a 5-minute TTL to avoid repeated expensive API calls. Cache entries are keyed by tenant (token+host hash) and request argument so cached data is never served across users or arguments.

### Key Models

`src/models/SupportedDevice.ts` defines `SupportedDevice` and `Firmware` types used for device/firmware listing and filtering.

## Conventions

- Prefer the simplest, cleanest solution; don't over-engineer. Write minimal comments — only for non-obvious *why*, never to narrate *what* the code does.
- Linting and formatting use **Biome** (not ESLint/Prettier)
- Tool names use kebab-case (e.g. `create-device`, `list-supported-firmwares`)
- Tool descriptions are plain prose; cross-reference related tools by name where it helps an agent sequence calls
- Local-filesystem tools gate on `isHttpRequest(extra)`: `download-pcap`, `upload-file`, `create-image`, and `install-profile` return `httpFilesystemDisabledError(...)` over HTTP; `download-matrix-test-results` and `create-screenshot` return their data inline but skip the local write over HTTP
- Error responses return `toolError(error)` — MCP content with `isError: true`; HTTP failures carry `status` and the response body in `details`
- `console.error` is used for logging (stdout is reserved for MCP protocol messages)
- Unit tests live next to sources as `*.test.ts` (vitest); the tool-handler suite in `src/tools/tools.test.ts` is table-driven — add a case when adding a tool
- All commits should be signed
