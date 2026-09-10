import type { InterconnectProtocol } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

const interfaceSchema = z
  .object({
    deviceId: z.string().describe('The device (instance) ID owning the interface.'),
    interfaceId: z.string().describe('The interface ID to include in the interconnect.'),
  })
  .describe('An interface to attach to the interconnect.');

const protocolSchema = z
  .enum(['can', 'uart', 'i2c', 'spi', 'gpio', 'usbh', 'eth'])
  .describe('The interconnect protocol.');

export function registerCreateInterconnectTool(server: McpServer) {
  server.registerTool(
    'create-interconnect',
    {
      title: 'Create Interconnect',
      description: 'Create an I/O interconnect for a project and attach virtual device interfaces.',
      inputSchema: z.object({
        name: z.string().describe('The name of the interconnect.'),
        protocol: protocolSchema,
        project: z.string().describe('The project ID to create the interconnect in.'),
        type: z.enum(['hub', 'switch']).describe('The interconnect type.'),
        interfaces: z.array(interfaceSchema).describe('The interfaces to attach to the interconnect.'),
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
        name,
        protocol,
        project,
        type,
        interfaces,
      }: {
        name: string;
        protocol: InterconnectProtocol;
        project: string;
        type: 'hub' | 'switch';
        interfaces: { deviceId: string; interfaceId: string }[];
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.create({ name, protocol, projectId: project, type, interfaces });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteInterconnectTool(server: McpServer) {
  server.registerTool(
    'delete-interconnect',
    {
      title: 'Delete Interconnect',
      description: 'Delete an I/O interconnect by its identifier.',
      inputSchema: z.object({
        interconnectId: z.string().describe('The interconnect identifier.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ interconnectId }: { interconnectId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.delete({ interconnectId });
        return toolSuccess(result ?? { success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetInterconnectTool(server: McpServer) {
  server.registerTool(
    'get-interconnect',
    {
      title: 'Get Interconnect',
      description: 'Get an I/O interconnect by its identifier.',
      inputSchema: z.object({
        interconnectId: z.string().describe('The interconnect identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ interconnectId }: { interconnectId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.get({ interconnectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerListInterconnectsTool(server: McpServer) {
  server.registerTool(
    'list-interconnects',
    {
      title: 'List Interconnects',
      description:
        'List I/O interconnects, optionally filtered by name, protocol, type, status, or project. Supports limit/offset paging.',
      inputSchema: z.object({
        limit: z.number().int().positive().optional().describe('Maximum number of results to return.'),
        offset: z.number().int().nonnegative().optional().describe('Number of results to skip, for paging.'),
        name: z.string().optional().describe('Filter by interconnect name (case insensitive).'),
        protocol: z.string().optional().describe('Filter by protocol (comma separated).'),
        type: z.enum(['hub', 'switch']).optional().describe('Filter by type.'),
        status: z.enum(['attached', 'detached', 'connected']).optional().describe('Filter by status.'),
        project: z.string().optional().describe('Filter by project ID (comma separated).'),
        sort: z.string().optional().describe('Sort order (e.g. "name" ascending, "-name" descending).'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        limit,
        offset,
        name,
        protocol,
        type,
        status,
        project,
        sort,
      }: {
        limit?: number;
        offset?: number;
        name?: string;
        protocol?: string;
        type?: 'hub' | 'switch';
        status?: 'attached' | 'detached' | 'connected';
        project?: string;
        sort?: string;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.list({
          limit,
          offset,
          name,
          protocol,
          type,
          status,
          projectId: project,
          sort,
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerPatchInterconnectTool(server: McpServer) {
  server.registerTool(
    'patch-interconnect',
    {
      title: 'Patch Interconnect',
      description: 'Partially update an I/O interconnect (name and/or attached interfaces).',
      inputSchema: z.object({
        interconnectId: z.string().describe('The interconnect identifier.'),
        name: z.string().optional().describe('The new name of the interconnect.'),
        interfaces: z.array(interfaceSchema).optional().describe('The interfaces to set on the interconnect.'),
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
        interconnectId,
        name,
        interfaces,
      }: {
        interconnectId: string;
        name?: string;
        interfaces?: { deviceId: string; interfaceId: string }[];
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.patch({ interconnectId, name, interfaces });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerUpdateInterconnectTool(server: McpServer) {
  server.registerTool(
    'update-interconnect',
    {
      title: 'Update Interconnect',
      description: 'Fully update (replace) an I/O interconnect definition.',
      inputSchema: z.object({
        interconnectId: z.string().describe('The interconnect identifier.'),
        name: z.string().describe('The name of the interconnect.'),
        interfaces: z.array(interfaceSchema).describe('The interfaces to attach to the interconnect.'),
        project: z.string().optional().describe('The project ID.'),
        protocol: protocolSchema.optional(),
        type: z.enum(['hub', 'switch']).optional().describe('The interconnect type.'),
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
        interconnectId,
        name,
        interfaces,
        project,
        protocol,
        type,
      }: {
        interconnectId: string;
        name: string;
        interfaces: { deviceId: string; interfaceId: string }[];
        project?: string;
        protocol?: InterconnectProtocol;
        type?: 'hub' | 'switch';
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.interconnects.update({
          interconnectId,
          name,
          interfaces,
          projectId: project,
          protocol,
          type,
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
