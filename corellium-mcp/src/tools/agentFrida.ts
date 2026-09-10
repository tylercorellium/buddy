import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

const instanceId = z.string().describe('The instance ID of the device. Must be a valid instance ID.');

export function registerRunFridaTool(server: McpServer) {
  server.registerTool(
    'run-frida',
    {
      title: 'Run Frida',
      description: 'Attach Frida to a target process on the VM by PID and process name.',
      inputSchema: z.object({
        instanceId,
        targetPid: z.string().describe('PID of the target process to attach to.'),
        targetName: z.string().describe('Name of the target process to attach to.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (
      { instanceId, targetPid, targetName }: { instanceId: string; targetPid: string; targetName: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        return toolSuccess(await client.agent.frida.run({ instanceId, targetPid, targetName }));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerListFridaProcessesTool(server: McpServer) {
  server.registerTool(
    'list-frida-processes',
    {
      title: 'List Frida Processes',
      description: 'Run frida-ps on the VM and return the list of processes.',
      inputSchema: z.object({ instanceId }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        return toolSuccess(await client.agent.frida.listProcesses({ instanceId }));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerKillFridaTool(server: McpServer) {
  server.registerTool(
    'kill-frida',
    {
      title: 'Kill Frida',
      description: 'Stop the running Frida session on the VM.',
      inputSchema: z.object({ instanceId }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        return toolSuccess(await client.agent.frida.kill({ instanceId }));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
