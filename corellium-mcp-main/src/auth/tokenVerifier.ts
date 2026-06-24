import axios from 'axios';
import { CORELLIUM_API_HOST } from '../config';

export interface AuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
  extra?: Record<string, unknown>;
}

/**
 * Validates a Corellium API token by making a lightweight call to the coordinator.
 * The coordinator handles API token → JWT exchange internally.
 * On success returns AuthInfo. On failure throws with a descriptive message.
 */
export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const coordinatorUrl = process.env.MCP_COORDINATOR_URL || CORELLIUM_API_HOST || 'http://localhost:1111';

  try {
    const response = await axios.get(`${coordinatorUrl}/api/v1/projects`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 10000,
    });

    // Extract user identity from response if available
    const userId = response.headers['x-user-id'] || 'corellium-user';

    return {
      token,
      clientId: String(userId),
      scopes: [],
    };
  } catch (error: any) {
    if (error.response?.status === 401 || error.response?.status === 403) {
      throw new Error('Invalid or expired Corellium API token');
    }
    throw new Error(`Token validation failed: ${error.message}`);
  }
}
