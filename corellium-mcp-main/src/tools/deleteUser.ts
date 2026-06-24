import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerDeleteUserTool(server: McpServer) {
  server.registerTool(
    'delete-user',
    {
      title: 'Delete User',
      description: 'Deletes a user account. Requires administrator privileges.',
      inputSchema: {
        userId: z.string().describe('The ID of the user to delete.'),
      },
    },
    async ({ userId }: { userId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.delete(`${apiHost}/api/v1/users/${userId}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data ?? { success: true }) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
