import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';
import fs from 'fs';

export function registerDownloadPcapTool(server: McpServer) {
  server.registerTool(
    'download-pcap',
    {
      title: 'Download PCAP',
      description: 'Download a PCAP network capture file from the device network monitor.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        outputPath: z.string().describe('Local file path to save the PCAP file (e.g. /tmp/capture.pcap).'),
      },
    },
    async ({ instanceId, outputPath }: { instanceId: string; outputPath: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/networkMonitor/pcap`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          responseType: 'arraybuffer',
        });
        fs.writeFileSync(outputPath, Buffer.from(response.data));
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: true, outputPath, size: response.data.byteLength }) }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ success: false, type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
