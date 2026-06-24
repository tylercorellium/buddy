import { Corellium } from 'corellium-typescript';
import { getCorelliumClient } from '../client';
import { CORELLIUM_API_KEY, CORELLIUM_API_HOST } from '../config';

/**
 * Auth info shape from the MCP SDK's RequestHandlerExtra.
 * Defined here to avoid importing MCP SDK types in every tool.
 */
interface AuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
  extra?: Record<string, unknown>;
}

interface ToolExtra {
  authInfo?: AuthInfo;
  [key: string]: unknown;
}

/**
 * Extracts auth context from a tool handler's `extra` parameter and returns
 * a Corellium SDK client scoped to the authenticated user.
 *
 * - HTTP mode: uses the user's token from extra.authInfo
 * - stdio mode: falls back to the global CORELLIUM_API_KEY env var
 */
export function getClientFromExtra(extra?: ToolExtra): Corellium {
  // HTTP mode: per-user token from auth middleware
  if (extra?.authInfo?.token) {
    const endpoint = CORELLIUM_API_HOST || 'http://localhost:1111';
    return getCorelliumClient(extra.authInfo.token, endpoint);
  }

  // stdio mode: global token from environment
  if (CORELLIUM_API_KEY && CORELLIUM_API_HOST) {
    return getCorelliumClient(CORELLIUM_API_KEY, CORELLIUM_API_HOST);
  }

  throw new Error(
    'No authentication context available. In HTTP mode, provide a Bearer token. ' +
    'In stdio mode, set CORELLIUM_API_KEY and CORELLIUM_API_HOST environment variables.'
  );
}

/**
 * Returns the API token and host for direct axios calls.
 * Tools that use axios instead of the SDK need the raw token and endpoint.
 */
export function getAuthFromExtra(extra?: ToolExtra): { apiKey: string; apiHost: string } {
  if (extra?.authInfo?.token) {
    const apiHost = CORELLIUM_API_HOST || 'http://localhost:1111';
    return { apiKey: extra.authInfo.token, apiHost };
  }

  if (CORELLIUM_API_KEY && CORELLIUM_API_HOST) {
    return { apiKey: CORELLIUM_API_KEY, apiHost: CORELLIUM_API_HOST };
  }

  throw new Error(
    'No authentication context available. In HTTP mode, provide a Bearer token. ' +
    'In stdio mode, set CORELLIUM_API_KEY and CORELLIUM_API_HOST environment variables.'
  );
}
