import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerAssignRoleTool(server: McpServer) {
  server.registerTool(
    'assign-role',
    {
      title: 'Assign Role',
      description: 'Assigns a role to a user within a project. Use list-roles to see available role IDs.',
      inputSchema: {
        projectId: z.string().describe('The project ID to assign the role in.'),
        userId: z.string().describe('The user ID to assign the role to.'),
        roleId: z.enum(['admin', '_member_']).describe('Role to assign: admin or _member_.'),
      },
    },
    async ({ projectId, userId, roleId }: { projectId: string; userId: string; roleId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.put(
          `${apiHost}/api/v1/projects/${projectId}/roles/users/${userId}/${roleId}`,
          {},
          { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' } }
        );
        return { content: [{ type: 'text', text: JSON.stringify(response.data ?? { success: true }) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
