import { ProjectsApi } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getConfigFromExtra } from '../utils/getClientFromExtra';
import { toolError } from '../utils/toolResult';

export function registerGetVpnConfigTool(server: McpServer) {
  server.registerTool(
    'get-vpn-config',
    {
      title: 'Get VPN Config',
      description: 'Downloads the OpenVPN (.ovpn) configuration file for a project.',
      inputSchema: z.object({
        projectId: z.string().describe('The project ID to get the VPN configuration for.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId }: { projectId: string }, ctx) => {
      try {
        const projectsApi = new ProjectsApi(getConfigFromExtra(ctx));
        const res = await projectsApi.v3GetProjectVpnConfigRaw({
          projectId,
          format: 'ovpn',
        });
        const config = await res.raw.text();
        return { content: [{ type: 'text' as const, text: config }] };
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
