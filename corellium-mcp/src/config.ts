import type { ServerOptions } from '@modelcontextprotocol/server';
import fs from 'node:fs';

export const CORELLIUM_API_KEY = process.env.CORELLIUM_API_KEY || '';
export const CORELLIUM_API_HOST = process.env.CORELLIUM_API_HOST || '';

// HTTP transport config
export const MCP_PORT = parseInt(process.env.MCP_PORT || '3100', 10);
// Falls back to nginx's localhost-only plain-HTTP listener, which routes /api/v1/*
// exactly as the public :443 listener does. Not coordinator's :1111 directly.
export const MCP_COORDINATOR_URL = process.env.MCP_COORDINATOR_URL || CORELLIUM_API_HOST || 'http://127.0.0.1:888';
// Bind localhost unless explicitly widened (e.g. MCP_BIND_HOST=0.0.0.0 behind
// a reverse proxy or container ingress).
export const MCP_BIND_HOST = process.env.MCP_BIND_HOST || '127.0.0.1';

// Cache lifetime advertised for cacheable results (SEP-2549 `ttlMs` /
// `cacheScope`, protocol revision 2026-07-28). Matches the 5-minute TTL already
// used for the device/firmware listings and for token validity, and bounds how
// long a client may hold a stale tool list after the package is upgraded under
// it.
const STATIC_RESULT_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Cache hints for the cacheable operations this server actually serves.
 *
 * Without these, cacheable 2026-07-28 results go out with the conservative
 * defaults (`ttlMs: 0`, `cacheScope: 'private'`), so every client re-fetches the
 * tool list on every connection. Both results here are fixed at build time:
 * tools are registered unconditionally at startup and none is added or removed
 * at runtime, and nothing in either result varies by caller (the HTTP
 * filesystem gating happens when a tool is called, not when it is listed).
 * That makes them safe for shared caches, hence `public`.
 *
 * Only two of the six cacheable operations are reachable here. The
 * `prompts/*` and `resources/*` entries would be dead configuration until this
 * server registers either primitive. Responses to 2025-era requests are never
 * affected. The type is derived from the SDK so an unknown operation key or a
 * negative TTL fails the build rather than throwing at construction.
 */
export const MCP_CACHE_HINTS: NonNullable<ServerOptions['cacheHints']> = {
  'tools/list': { ttlMs: STATIC_RESULT_CACHE_TTL_MS, cacheScope: 'public' },
  'server/discover': { ttlMs: STATIC_RESULT_CACHE_TTL_MS, cacheScope: 'public' },
};

// Node-local config written by `configure` (configure/mcp.ts) on every
// (re)install. Carries the per-cluster values — mcpAllowedOrigins and the
// clusterEnabled kill switch. Overridable via MCP_CONFIG_FILE for dev/tests.
export const MCP_CONFIG_FILE = process.env.MCP_CONFIG_FILE || '/etc/corellium/corellium-mcp.json';

interface McpFileConfig {
  mcpAllowedOrigins?: string;
  clusterEnabled?: boolean;
}

// ENOENT-safe read of the node-local config. A missing file (stdio/dev, or a
// controller that never ran `configure`) or malformed JSON degrades to {} so
// startup never crashes on a broken/absent file.
function loadFileConfig(): McpFileConfig {
  try {
    return JSON.parse(fs.readFileSync(MCP_CONFIG_FILE, 'utf8')) as McpFileConfig;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error(`corellium-mcp: ignoring unreadable ${MCP_CONFIG_FILE}: ${(err as Error).message}`);
    }
    return {};
  }
}

// Split a comma-separated origins string into a trimmed, non-empty list, or
// undefined when there is nothing usable — so callers can ??-chain env → file.
function parseOrigins(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const origins = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return origins.length > 0 ? origins : undefined;
}

// Allowed origins are fixed at install time (the per-cluster domain), so resolve
// once at startup: env wins, then the node-local file, else undefined (no origin
// restriction — non-browser MCP clients send no Origin header).
export const MCP_ALLOWED_ORIGINS =
  parseOrigins(process.env.MCP_ALLOWED_ORIGINS) ?? parseOrigins(loadFileConfig().mcpAllowedOrigins);

// true (default) keeps TLS certificate verification on; set the env var to "0"
// to accept a self-signed coordinator certificate. The relaxed setting is
// scoped to coordinator/API fetches (see src/utils/tls.ts), not the process.
export const MCP_TLS_REJECT_UNAUTHORIZED = process.env.MCP_TLS_REJECT_UNAUTHORIZED !== '0';

// Live re-read of the clusterEnabled kill switch, mtime-cached so the request
// path re-parses only when `configure` (or an operator) rewrites the file. This
// lets a cluster be enabled/disabled from the frontend without restarting the
// MCP process. Fail-open: a missing/malformed/unreadable file leaves the cluster
// enabled — a deliberate disable is written as `clusterEnabled: false`, never
// implied by an absent file. MCP_CLUSTER_ENABLED (0/1) is an explicit override
// for dev/tests and short-circuits the file entirely.
let cachedClusterEnabled = true;
let cachedMtimeMs = Number.NaN;

export function isClusterEnabled(): boolean {
  const override = process.env.MCP_CLUSTER_ENABLED;
  if (override === '0') return false;
  if (override === '1') return true;

  try {
    const { mtimeMs } = fs.statSync(MCP_CONFIG_FILE);
    if (mtimeMs !== cachedMtimeMs) {
      const parsed = JSON.parse(fs.readFileSync(MCP_CONFIG_FILE, 'utf8')) as McpFileConfig;
      cachedClusterEnabled = parsed.clusterEnabled !== false;
      cachedMtimeMs = mtimeMs;
    }
  } catch {
    // ENOENT or malformed JSON → enabled. Reset the mtime so a later valid write
    // is picked up rather than masked by a stale cache entry.
    cachedClusterEnabled = true;
    cachedMtimeMs = Number.NaN;
  }
  return cachedClusterEnabled;
}

/**
 * Single source of truth for the coordinator base URL used to validate Bearer
 * tokens in HTTP mode. Prefers MCP_COORDINATOR_URL, then CORELLIUM_API_HOST,
 * then the controller-local default. Read via this helper everywhere so the
 * fallback chain is defined once.
 */
export function coordinatorUrl(): string {
  return process.env.MCP_COORDINATOR_URL || CORELLIUM_API_HOST || 'http://localhost:1111';
}

export const maskKey = (key: string) => (key ? `${key.slice(0, 4)}...${key.slice(-4)}` : '');
