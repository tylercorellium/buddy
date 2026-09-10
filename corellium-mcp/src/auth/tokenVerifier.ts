import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/client';
import { coordinatorUrl } from '../config';
import { coordinatorFetch } from '../utils/tls';

export interface AuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
  extra?: Record<string, unknown>;
}

// How long a validated token is accepted before the next session re-checks it
// against the coordinator. Matches the client cache TTL (5 minutes).
const TOKEN_VALIDITY_SECONDS = 5 * 60;

/**
 * Validates a Corellium API token by making a lightweight authenticated call to
 * the coordinator (which handles API token → JWT exchange internally).
 *
 * On success returns AuthInfo. On an invalid/expired token throws an
 * OAuthError carrying OAuthErrorCode.InvalidToken so the bearer-auth
 * middleware responds 401 with a WWW-Authenticate challenge (a spec-conformant
 * client then re-authenticates); a genuine coordinator/network fault throws a
 * plain Error (surfaced as 500).
 *
 * The error type matters: the v2 Express middleware only recognises OAuthError.
 * A plain Error — or the removed legacy InvalidTokenError — falls through as an
 * unexpected failure and surfaces as 500, turning a routine re-auth into an
 * apparent server fault.
 *
 * Self-signed coordinator TLS is opted in with MCP_TLS_REJECT_UNAUTHORIZED=0,
 * scoped to this fetch via coordinatorFetch — not the whole process.
 */
export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const url = coordinatorUrl();

  let response: Response;
  try {
    // limit=1 keeps the liveness probe cheap; we only need the auth outcome.
    response = await coordinatorFetch(`${url}/api/v3/projects?limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Token validation failed (coordinator: ${url}):`, message);
    throw new Error(`Token validation failed: ${message}`);
  }

  if (response.status === 401 || response.status === 403) {
    throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired Corellium API token');
  }
  if (!response.ok) {
    console.error(`Token validation failed (coordinator: ${url}): HTTP ${response.status}`);
    throw new Error(`Token validation failed: HTTP ${response.status}`);
  }

  // Extract user identity from response if available
  const userId = response.headers.get('x-user-id') || 'corellium-user';

  // The coordinator exchanges the API token for a JWT internally and does not
  // expose an expiry, but the MCP bearer-auth middleware requires expiresAt.
  // Set a short validity window so the token is re-checked against the
  // coordinator on the next session after it lapses (seconds since epoch).
  const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_VALIDITY_SECONDS;

  return {
    token,
    clientId: userId,
    scopes: [],
    expiresAt,
  };
}
