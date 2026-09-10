import type { Configuration, CorelliumClient } from '@corellium/sdk';
import { getCorelliumClient, getCorelliumConfig, hashToken } from '../client';
import { CORELLIUM_API_HOST, CORELLIUM_API_KEY } from '../config';

/**
 * Auth info shape from the MCP SDK's request context.
 * Defined here to avoid importing MCP SDK types in every tool.
 */
interface AuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
  extra?: Record<string, unknown>;
}

/**
 * The subset of the SDK's tool-handler context this module reads.
 *
 * SDK v2 nests the authenticated principal under `ctx.http`; only the HTTP
 * transport populates it, so a stdio call has no `http` at all. Note there is
 * deliberately no index signature: an `authInfo` at the top level (the v1
 * shape) must fail to compile rather than silently read `undefined` and fall
 * through to the server's global API key.
 */
interface ToolExtra {
  http?: {
    authInfo?: AuthInfo;
  };
}

/**
 * True when the tool call arrived over the HTTP transport (the bearer-auth
 * middleware populated `ctx.http.authInfo`). stdio calls have no `http`.
 * Used to gate tools that touch the server's local filesystem, which is safe
 * for a single local user but a remote read/write primitive over HTTP.
 */
export function isHttpRequest(extra?: ToolExtra): boolean {
  return !!extra?.http?.authInfo?.token;
}

/**
 * Resolves the auth context from a tool handler's `extra` parameter.
 *
 * - HTTP mode: uses the user's token from extra.authInfo
 * - stdio mode: falls back to the global CORELLIUM_API_KEY env var
 */
function resolveAuth(extra?: ToolExtra): { token: string; apiHost: string } {
  // HTTP mode: per-user token from auth middleware
  const httpToken = extra?.http?.authInfo?.token;
  if (httpToken) {
    const apiHost = CORELLIUM_API_HOST || 'http://localhost:1111';
    return { token: httpToken, apiHost };
  }

  // stdio mode: global token from environment
  if (CORELLIUM_API_KEY && CORELLIUM_API_HOST) {
    return { token: CORELLIUM_API_KEY, apiHost: CORELLIUM_API_HOST };
  }

  throw new Error(
    'No authentication context available. In HTTP mode, provide a Bearer token. ' +
      'In stdio mode, set CORELLIUM_API_KEY and CORELLIUM_API_HOST environment variables.',
  );
}

/**
 * Returns a Corellium SDK client scoped to the authenticated user.
 */
export function getClientFromExtra(extra?: ToolExtra): CorelliumClient {
  const { token, apiHost } = resolveAuth(extra);
  return getCorelliumClient(token, apiHost);
}

/**
 * Returns the SDK Configuration scoped to the authenticated user, for tools
 * that instantiate a tag *Api class directly (Raw response variants).
 */
export function getConfigFromExtra(extra?: ToolExtra): Configuration {
  const { token, apiHost } = resolveAuth(extra);
  return getCorelliumConfig(token, apiHost);
}

/**
 * Stable per-tenant cache key for the resolved auth context. Tools with their
 * own response caches must namespace entries by this value so one user never
 * sees another user's cached data in HTTP multi-user mode.
 */
export function getTenantKey(extra?: ToolExtra): string {
  const { token, apiHost } = resolveAuth(extra);
  return hashToken(token + apiHost);
}
