import { Corellium } from 'corellium-typescript';
import { createHash } from 'crypto';

/**
 * Cache of Corellium SDK instances keyed by token hash.
 * Avoids creating a new client for every tool invocation from the same user.
 */
const clientCache = new Map<string, { client: Corellium; createdAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * Returns a Corellium SDK client for the given API token and endpoint.
 * Clients are cached by token hash with a 5-minute TTL.
 */
export function getCorelliumClient(token: string, endpoint: string): Corellium {
  const key = hashToken(token + endpoint);
  const now = Date.now();

  const cached = clientCache.get(key);
  if (cached && now - cached.createdAt < CACHE_TTL_MS) {
    return cached.client;
  }

  const client = new Corellium(token, { endpoint });
  clientCache.set(key, { client, createdAt: now });

  // Prune expired entries periodically
  if (clientCache.size > 50) {
    for (const [k, v] of clientCache) {
      if (now - v.createdAt >= CACHE_TTL_MS) {
        clientCache.delete(k);
      }
    }
  }

  return client;
}
