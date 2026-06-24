import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';
import fs from 'fs';

export function registerInstallProfileTool(server: McpServer) {
  server.registerTool(
    'install-profile',
    {
      title: 'Install Profile',
      description: 'Installs an MDM/configuration profile (.mobileconfig) on an iOS device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the iOS device.'),
        profilePath: z.string().describe('Local path to the .mobileconfig profile file to install.'),
      },
    },
    async ({ instanceId, profilePath }: { instanceId: string; profilePath: string }, extra) => {
      try {
        if (!fs.existsSync(profilePath)) {
          return { content: [{ type: 'text', text: JSON.stringify({ error: `File not found: ${profilePath}` }) }] };
        }
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/profile/install`;
        const response = await axios.post(url, fs.createReadStream(profilePath), {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/octet-stream',
          },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
