import fs from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { httpFilesystemDisabledError, toolError, toolSuccess } from '../utils/toolResult';

export function registerAttachInterfaceTool(server: McpServer) {
  server.registerTool(
    'attach-interface',
    {
      title: 'Attach Interface',
      description: 'Attach an I/O interface to an I/O interconnect for the specified instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        interfaceId: z.string().describe('The ID of the interface to attach.'),
        interconnectId: z.string().describe('The ID of the interconnect to attach the interface to.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, interfaceId, interconnectId }: { instanceId: string; interfaceId: string; interconnectId: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.attachInterface({ instanceId, interfaceId, interconnectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerClearPanicsTool(server: McpServer) {
  server.registerTool(
    'clear-panics',
    {
      title: 'Clear Panics',
      description: 'Clear the recorded kernel panics for the specified instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.clearPanics({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDetachInterfaceTool(server: McpServer) {
  server.registerTool(
    'detach-interface',
    {
      title: 'Detach Interface',
      description: 'Detach an I/O interface from an I/O interconnect for the specified instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        interfaceId: z.string().describe('The ID of the interface to detach.'),
        interconnectId: z.string().describe('The ID of the interconnect the interface is attached to.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, interfaceId, interconnectId }: { instanceId: string; interfaceId: string; interconnectId: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.detachInterface({ instanceId, interfaceId, interconnectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDownloadNetdumpPcapTool(server: McpServer) {
  server.registerTool(
    'download-netdump-pcap',
    {
      title: 'Download Netdump PCAP',
      description:
        'Download the netdump PCAP network capture file for an instance to a local path. Writes to the server filesystem, so it is available only in stdio (local) mode, not over HTTP.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        outputPath: z.string().describe('Local file path to save the PCAP file (e.g. /tmp/netdump.pcap).'),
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
        return httpFilesystemDisabledError('download-netdump-pcap');
      }
      try {
        const client = getClientFromExtra(ctx);
        const blob = await client.instances.downloadNetdumpPcap({ instanceId });
        const buffer = Buffer.from(await blob.arrayBuffer());
        fs.writeFileSync(outputPath, buffer);
        return toolSuccess({ success: true, outputPath, size: buffer.byteLength });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetConsoleTool(server: McpServer) {
  server.registerTool(
    'get-console',
    {
      title: 'Get Console',
      description: 'Returns the serial console websocket endpoint URL for the device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const endpoint = await client.instances.getConsole({ instanceId });
        return toolSuccess(endpoint);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetQuickConnectCommandTool(server: McpServer) {
  server.registerTool(
    'get-quick-connect-command',
    {
      title: 'Get Quick Connect Command',
      description: 'Returns the quick-connect shell command for connecting to the device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const command = await client.instances.getQuickConnectCommand({ instanceId });
        return { content: [{ type: 'text' as const, text: command }] };
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerMediaPlayTool(server: McpServer) {
  server.registerTool(
    'media-play',
    {
      title: 'Media Play',
      description:
        'Play media on the device, from either an uploaded image ID or a URL. Provide exactly one of imageId or url.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        imageId: z.string().optional().describe('The ID of an uploaded image to play.'),
        url: z.string().optional().describe('A URL of the media to play.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, imageId, url }: { instanceId: string; imageId?: string; url?: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.mediaPlay({ instanceId, imageId, url });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerMediaStopTool(server: McpServer) {
  server.registerTool(
    'media-stop',
    {
      title: 'Media Stop',
      description: 'Stop media playback on the device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.mediaStop({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerRestoreBackupTool(server: McpServer) {
  server.registerTool(
    'restore-backup',
    {
      title: 'Restore Backup',
      description: 'Restore a device backup for the specified instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        password: z.string().optional().describe('Optional password protecting the backup.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, password }: { instanceId: string; password?: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.restoreBackup({ instanceId, password });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerSetDeviceStateTool(server: McpServer) {
  server.registerTool(
    'set-device-state',
    {
      title: 'Set Device State',
      description: 'Set the power/run state of the device (e.g. turn it on or off).',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        state: z
          .enum(['on', 'off', 'booting', 'deleting', 'creating', 'restoring', 'paused', 'rebooting', 'error'])
          .describe('The desired instance state. Commonly "on" or "off".'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        state,
      }: {
        instanceId: string;
        state: 'on' | 'off' | 'booting' | 'deleting' | 'creating' | 'restoring' | 'paused' | 'rebooting' | 'error';
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.setState({ instanceId, state });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStartNetdumpTool(server: McpServer) {
  server.registerTool(
    'start-netdump',
    {
      title: 'Start Netdump',
      description:
        'Start a netdump network capture on the device, optionally filtered by ports, protocols, or processes.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        portRanges: z.array(z.string()).optional().describe('Port ranges to capture (e.g. ["80-90"]).'),
        srcPorts: z.array(z.string()).optional().describe('Source ports to capture.'),
        dstPorts: z.array(z.string()).optional().describe('Destination ports to capture.'),
        ports: z.array(z.string()).optional().describe('Ports to capture.'),
        protocols: z.array(z.string()).optional().describe('Protocols to capture (e.g. ["tcp"]).'),
        processes: z.array(z.string()).optional().describe('Process names to capture.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        portRanges,
        srcPorts,
        dstPorts,
        ports,
        protocols,
        processes,
      }: {
        instanceId: string;
        portRanges?: string[];
        srcPorts?: string[];
        dstPorts?: string[];
        ports?: string[];
        protocols?: string[];
        processes?: string[];
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.startNetdump({
          instanceId,
          portRanges,
          srcPorts,
          dstPorts,
          ports,
          protocols,
          processes,
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStopNetdumpTool(server: McpServer) {
  server.registerTool(
    'stop-netdump',
    {
      title: 'Stop Netdump',
      description: 'Stop the running netdump network capture on the device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.stopNetdump({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerUpgradeDeviceTool(server: McpServer) {
  server.registerTool(
    'upgrade-device',
    {
      title: 'Upgrade Device',
      description: 'Upgrade the device to a different OS version or build.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        os: z.string().describe('The target OS version to upgrade to.'),
        osBuild: z.string().optional().describe('The specific OS build to upgrade to.'),
        imageId: z.string().optional().describe('The ID of a firmware image to upgrade with.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, os, osBuild, imageId }: { instanceId: string; os: string; osBuild?: string; imageId?: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.upgrade({ instanceId, osVersion: os, osBuild, imageId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
