# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Corellium MCP is a Model Context Protocol (MCP) server that exposes 25+ tools for AI agents to manage Corellium mobile device emulation and run MATRIX security assessments. It communicates over stdio transport using the `@modelcontextprotocol/sdk`.

## Commands

```bash
npm run dev          # Run locally with tsx (hot-reload)
npm run build        # Compile TypeScript to dist/
npm start            # Run compiled dist/index.js
npm run typecheck    # Type-check without emitting
npm run lint         # Lint with Biome
npm run lint:fix     # Auto-fix lint issues
npm run format       # Format with Biome
```

Requires Node.js >= 22. No test framework is currently configured.

## Environment Variables

- `CORELLIUM_API_KEY` -- Bearer token for Corellium API authentication
- `CORELLIUM_API_HOST` -- Base URL for Corellium API (e.g. `https://app.corellium.com`)

Both are required; the server exits immediately if either is missing (`src/corellium.ts`).

## Architecture

### Entry Point & Server Setup

`src/index.ts` creates an `McpServer`, registers all tools, and connects via `StdioServerTransport`. Each tool is independently registered through a `register*Tool(server)` function.

### Tool Registration Pattern

Every tool follows the same structure in `src/tools/`:

1. Export a `register<Name>Tool(server: McpServer)` function
2. Call `server.registerTool(toolName, { title, description, inputSchema }, handler)`
3. Input validation uses Zod schemas passed directly as `inputSchema`
4. Handler returns `{ content: [{ type: 'text', text: JSON.stringify(...) }] }`
5. Re-export from `src/tools/index.ts`
6. Register in `src/index.ts`

### Two API Integration Approaches

- **Corellium SDK** (`corellium-typescript`): Used for standard operations -- devices, projects, apps. The singleton client is initialized in `src/corellium.ts`.
- **Direct HTTP** (`axios`): Used for MATRIX assessment endpoints and file uploads where the SDK doesn't cover. These hit `${CORELLIUM_API_HOST}/api/v1/...` with Bearer token auth.

### MATRIX Assessment Workflow

The MATRIX tools have a strict sequencing dependency. The `helper.ts` file defines `getMatrixAssessmentPromptSequence()` which returns the canonical step order. The flow is:

list-devices → get-device-status → unlock-device → get-app-install-status → upload-file → install-app → list-apps → (optional: create-image for wordlist) → create-assessment → list-assessments → start-assessment-monitoring → stop-assessment-monitoring → run-matrix-test → download-matrix-test-results

### Caching

`src/tools/listSupported.ts` caches device and firmware listings with a 5-minute TTL to avoid repeated expensive API calls. The iOS firmware list is further filtered to a hardcoded set of build IDs.

### Key Models

`src/models/SupportedDevice.ts` defines `SupportedDevice` and `Firmware` types used for device/firmware listing and filtering.

## Conventions

- Linting and formatting use **Biome** (not ESLint/Prettier)
- Tool names use kebab-case (e.g. `create-device`, `list-supported-firmwares`)
- Tool descriptions include `# Agent Notes` sections with cross-references to related tools
- Error responses return `{ success: false, type: 'text', text: JSON.stringify({ error }) }` rather than throwing
- `console.error` is used for logging (stdout is reserved for MCP protocol messages)
- All commits should be signed
