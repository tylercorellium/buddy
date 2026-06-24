import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerUpdateProjectTool(server: McpServer) {
  server.registerTool(
    'update-project',
    {
      title: 'Update Project',
      description: 'Update a project name or resource quotas.',
      inputSchema: {
        projectId: z.string().describe('The project ID to update.'),
        name: z.string().optional().describe('New name for the project.'),
        quotas: z.object({ cores: z.number().int().optional() }).optional().describe('Resource quotas (e.g. { cores: 8 }).'),
      },
    },
    async ({ projectId, name, quotas }: { projectId: string; name?: string; quotas?: { cores?: number } }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const body: Record<string, unknown> = {};
        if (name !== undefined) body.name = name;
        if (quotas !== undefined) body.quotas = quotas;
        const response = await axios.patch(`${apiHost}/api/v1/projects/${projectId}`, body, {
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
