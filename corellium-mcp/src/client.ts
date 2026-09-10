import { createHash } from 'node:crypto';
import { Configuration, CorelliumClient, type Middleware } from '@corellium/sdk';
import { coordinatorFetch } from './utils/tls';

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Compatibility shim for instance creation.
 *
 * The pinned `@corellium/sdk` is generated from an OpenAPI spec (7.11.x) that
 * names the instance-create OS field `os`, but the deployed coordinator's v3 API
 * has renamed it to `osVersion` and rejects `os` outright:
 *   HTTP 400 ValidationError — `The v3 field "os" is not supported; use "osVersion"`.
 * The SDK's request serializer (`CreateInstanceBodyToJSON`) is a fixed key
 * whitelist, so the rename cannot be done at the call site — an extra `osVersion`
 * property would be stripped before it reaches the wire. We rewrite the already-
 * serialized request body here instead, scoped to `POST /v3/instances`.
 *
 * Remove this once `@corellium/sdk` is regenerated against a spec that uses
 * `osVersion`.
 */
export function rewriteInstanceCreateOsField(url: string, init: RequestInit): RequestInit | undefined {
  const method = (init.method ?? 'GET').toUpperCase();
  const isInstanceCreate = method === 'POST' && /\/v3\/instances\/?(?:\?.*)?$/.test(url);
  if (!isInstanceCreate || typeof init.body !== 'string') {
    return undefined;
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(init.body);
  } catch {
    return undefined;
  }
  if (!('os' in payload) || 'osVersion' in payload) {
    return undefined;
  }
  const { os, ...rest } = payload;
  return { ...init, body: JSON.stringify({ ...rest, osVersion: os }) };
}

const osVersionCompatMiddleware: Middleware = {
  pre: async ({ url, init }) => {
    const rewritten = rewriteInstanceCreateOsField(url, init);
    return rewritten ? { url, init: rewritten } : undefined;
  },
};

/**
 * TTL cache keyed by token hash. Avoids re-instantiating the client (and its
 * per-tag API classes) for every tool invocation from the same user.
 */
class TtlCache<T> {
  private entries = new Map<string, { value: T; createdAt: number }>();

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (Date.now() - entry.createdAt >= CACHE_TTL_MS) {
      // Evict on read so expired entries never linger.
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.set(key, { value, createdAt: Date.now() });
    // Prune expired entries periodically
    if (this.entries.size > 50) {
      const now = Date.now();
      for (const [k, v] of this.entries) {
        if (now - v.createdAt >= CACHE_TTL_MS) {
          this.entries.delete(k);
        }
      }
    }
  }
}

const clientCache = new TtlCache<CorelliumClient>();
const configCache = new TtlCache<Configuration>();

/**
 * Stable, non-reversible key for a token (+host). Used both to key the client
 * cache and to scope per-tool response caches to a single tenant so cached data
 * is never served across users in HTTP multi-user mode.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * Builds the SDK Configuration for a token + host. The spec's server URL is
 * `https://{host}/api` and every operation path starts with `/v{n}/...`, so the
 * basePath is the API host with the `/api` suffix.
 */
export function createCorelliumConfig(token: string, apiHost: string): Configuration {
  return new Configuration({
    basePath: `${apiHost.replace(/\/+$/, '')}/api`,
    accessToken: token,
    // Route SDK requests through coordinatorFetch so self-signed TLS relaxation
    // (MCP_TLS_REJECT_UNAUTHORIZED=0) is scoped to Corellium calls, not global.
    fetchApi: coordinatorFetch,
    // Rewrite the instance-create `os` field to `osVersion` for the current
    // coordinator API (see rewriteInstanceCreateOsField).
    middleware: [osVersionCompatMiddleware],
  });
}

/**
 * Returns a Corellium SDK client for the given API token and host.
 * Clients are cached by token hash with a 5-minute TTL.
 */
export function getCorelliumClient(token: string, apiHost: string): CorelliumClient {
  const key = hashToken(token + apiHost);
  const cached = clientCache.get(key);
  if (cached) {
    return cached;
  }
  const client = new CorelliumClient(createCorelliumConfig(token, apiHost));
  clientCache.set(key, client);
  return client;
}

/**
 * Returns the SDK Configuration for the given API token and host, for tools
 * that must instantiate a tag *Api class directly (Raw response variants).
 * Configurations are cached by token hash with a 5-minute TTL.
 */
export function getCorelliumConfig(token: string, apiHost: string): Configuration {
  const key = hashToken(token + apiHost);
  const cached = configCache.get(key);
  if (cached) {
    return cached;
  }
  const config = createCorelliumConfig(token, apiHost);
  configCache.set(key, config);
  return config;
}
