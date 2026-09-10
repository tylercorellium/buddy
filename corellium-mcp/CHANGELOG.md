# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - unreleased

### Changed (breaking)

- **List tools now return the v3 paginated envelope** (`{ results, count, total, limit, offset, hasMore }`) instead of a bare array. Consumers that indexed the array directly must read `.results`. `list-devices`, `list-projects`, `list-teams`, and `list-roles` now accept optional `limit`/`offset` arguments for paging.
- All tools call the Corellium API through the generated `@corellium/sdk` top-level facade (`client.<namespace>.*`); the previous `corellium-typescript` and raw-axios paths are gone.

### Fixed

- `list-supported-firmwares` no longer 404s for devices whose model is shared across flavors (e.g. Android `ranchu`). Device arguments now resolve by flavor first, then model.
- `set-gpio` input schema now matches the API's structured GPIO shape (`{ <name>: { bitCount, banks } }`) instead of a flat `{ pin: value }` map that the API rejected.
- Invalid or expired Bearer tokens now return HTTP `401` (with a `WWW-Authenticate` challenge) in HTTP mode instead of `500`.
- The `list-supported-firmwares` results are no longer silently filtered to a hardcoded set of iOS build IDs.

### Security

- Server-local filesystem tools are guarded over the HTTP transport, where a caller-supplied path would be a remote filesystem primitive: `download-pcap`, `upload-file`, `create-image`, and `install-profile` are disabled over HTTP; `download-matrix-test-results` and `create-screenshot` return their data inline but skip the local-file write. All remain fully available in stdio/local mode.
- `MCP_TLS_REJECT_UNAUTHORIZED=0` now scopes relaxed TLS verification to Corellium/coordinator requests via a dedicated dispatcher, instead of disabling verification process-wide.
- Per-tenant response caches: `list-supported-*` cache entries are keyed by token+host so one user's cached data is never served to another in HTTP multi-user mode.
- Bumped `@modelcontextprotocol/sdk` to resolve a ReDoS advisory (GHSA-8r9q-7v3j-jr4g) and related dependency vulnerabilities.

### Added

- First CI workflow (type-check, lint, test, build, audit).
- Community-health files: `CONTRIBUTING.md`, `SECURITY.md`, this changelog.
- Response size cap (~1 MB) on tool output to protect the client/model context.
- Idle HTTP session eviction and a default request timeout on API calls.
- `#!/usr/bin/env node` shebang so the `corellium-mcp` bin runs via `npx`.

## [1.0.0]

- Initial release: 72 MCP tools over stdio and StreamableHTTP transports.
