import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerGetVpnConfigTool(server: McpServer) {
  server.registerTool(
    'get-vpn-config',
    {
      title: 'Get VPN Config',
      description: 'Downloads the OpenVPN (.ovpn) configuration file for a project.',
      inputSchema: {
        projectId: z.string().describe('The project ID to get the VPN configuration for.'),
      },
    },
    async ({ projectId }: { projectId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.get(`${apiHost}/api/v1/projects/${projectId}/vpnconfig/ovpn`, {
          responseType: 'text',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: String(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
