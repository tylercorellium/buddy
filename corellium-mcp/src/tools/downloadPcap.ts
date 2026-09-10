import fs from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { httpFilesystemDisabledError, toolError, toolSuccess } from '../utils/toolResult';

export function registerDownloadPcapTool(server: McpServer) {
  server.registerTool(
    'download-pcap',
    {
      title: 'Download PCAP',
      description:
        'Download a PCAP network capture file from the device network monitor to a local path. Writes to the server filesystem, so it is available only in stdio (local) mode, not over HTTP.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        outputPath: z.string().describe('Local file path to save the PCAP file (e.g. /tmp/capture.pcap).'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, outputPath }: { instanceId: string; outputPath: string }, ctx) => {
      // The output path is a server-side path; over HTTP that is a remote write
      // primitive. Only expose it to the single local user in stdio mode.
      if (isHttpRequest(ctx)) {
        return httpFilesystemDisabledError('download-pcap');
      }
      try {
        const client = getClientFromExtra(ctx);
        const blob = await client.instances.downloadNetworkMonitorPcap({ instanceId });
        const buffer = Buffer.from(await blob.arrayBuffer());
        fs.writeFileSync(outputPath, buffer);
        return toolSuccess({ success: true, outputPath, size: buffer.byteLength });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
