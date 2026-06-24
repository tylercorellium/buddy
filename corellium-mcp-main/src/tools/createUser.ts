import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerCreateUserTool(server: McpServer) {
  server.registerTool(
    'create-user',
    {
      title: 'Create User',
      description: 'Creates a new user account. Requires administrator privileges.',
      inputSchema: {
        email: z.string().email().describe('Email address for the new user.'),
        name: z.string().describe('Display name for the new user.'),
        password: z.string().describe('Initial password for the new user.'),
        administrator: z.boolean().optional().default(false).describe('Grant administrator privileges.'),
      },
    },
    async ({ email, name, password, administrator }: { email: string; name: string; password: string; administrator?: boolean }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.post(`${apiHost}/api/v1/users`, { email, name, password, administrator }, {
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
