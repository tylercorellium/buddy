import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

const instanceId = z.string().describe('The instance ID of the device. Must be a valid instance ID.');
const containerId = z
  .string()
  .describe('Container identifier: the numeric suffix of the container name (e.g. "1" for container1).');
const packageName = z.string().describe('Android package name of the application (e.g. com.example.app).');
const activityName = z.string().describe('Android activity name to launch (e.g. .MainActivity).');

export function registerListContainersTool(server: McpServer) {
  server.registerTool(
    'list-containers',
    {
      title: 'List Containers',
      description: 'List the nested Android containers on the VM (Android only).',
      inputSchema: z.object({ instanceId }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        return toolSuccess(await client.agent.containers.list({ instanceId }));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStartContainerTool(server: McpServer) {
  server.registerTool(
    'start-container',
    {
      title: 'Start Container',
      description: 'Start a nested container on the VM (Android only).',
      inputSchema: z.object({ instanceId, containerId }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ instanceId, containerId }: { instanceId: string; containerId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.containers.start({ instanceId, containerId });
        return toolSuccess({ success: true, message: `Container ${containerId} started` });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStopContainerTool(server: McpServer) {
  server.registerTool(
    'stop-container',
    {
      title: 'Stop Container',
      description: 'Stop a nested container on the VM (Android only).',
      inputSchema: z.object({ instanceId, containerId }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ instanceId, containerId }: { instanceId: string; containerId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.containers.stop({ instanceId, containerId });
        return toolSuccess({ success: true, message: `Container ${containerId} stopped` });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStartContainerAppTool(server: McpServer) {
  server.registerTool(
    'start-container-app',
    {
      title: 'Start App in Container',
      description: 'Start an Android application in a nested container (Android only).',
      inputSchema: z.object({ instanceId, containerId, packageName, activityName }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (
      {
        instanceId,
        containerId,
        packageName,
        activityName,
      }: { instanceId: string; containerId: string; packageName: string; activityName: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.containers.startApp({ instanceId, containerId, packageName, activityName });
        return toolSuccess({
          success: true,
          message: `Started ${packageName}/${activityName} in container ${containerId}`,
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStopContainerAppTool(server: McpServer) {
  server.registerTool(
    'stop-container-app',
    {
      title: 'Stop Monitored App in Container',
      description: 'Stop the monitored Android application in a nested container, if one is monitored (Android only).',
      inputSchema: z.object({ instanceId, containerId }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ instanceId, containerId }: { instanceId: string; containerId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.containers.stopApp({ instanceId, containerId });
        return toolSuccess({ success: true, message: `Stopped monitored app in container ${containerId}` });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerStartContainerAppMonitoredTool(server: McpServer) {
  server.registerTool(
    'start-container-app-monitored',
    {
      title: 'Start and Monitor App in Container',
      description: 'Start an Android application in a nested container and monitor it (Android only).',
      inputSchema: z.object({ instanceId, containerId, packageName, activityName }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (
      {
        instanceId,
        containerId,
        packageName,
        activityName,
      }: { instanceId: string; containerId: string; packageName: string; activityName: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.containers.startAppMonitored({ instanceId, containerId, packageName, activityName });
        return toolSuccess({
          success: true,
          message: `Started and monitoring ${packageName}/${activityName} in container ${containerId}`,
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetContainerHealthTool(server: McpServer) {
  server.registerTool(
    'get-container-health',
    {
      title: 'Get Container Health',
      description: 'Get the health of a nested container on the VM (Android only).',
      inputSchema: z.object({ instanceId, containerId }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ instanceId, containerId }: { instanceId: string; containerId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        return toolSuccess(await client.agent.containers.getHealth({ instanceId, containerId }));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
