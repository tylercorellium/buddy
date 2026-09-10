import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetProjectTool(server: McpServer) {
  server.registerTool(
    'get-project',
    {
      title: 'Get Project',
      description: 'Get a single project by its ID.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId }: { projectId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.get({ projectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerListProjectKeysTool(server: McpServer) {
  server.registerTool(
    'list-project-keys',
    {
      title: 'List Project Keys',
      description: 'List the authorized (SSH/ADB) keys for a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
        limit: z.number().optional().describe('Maximum number of results to return.'),
        offset: z.number().optional().describe('Number of results to skip.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId, limit, offset }: { projectId: string; limit?: number; offset?: number }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.keys.list({ projectId, limit, offset });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerCreateProjectKeyTool(server: McpServer) {
  server.registerTool(
    'create-project-key',
    {
      title: 'Create Project Key',
      description: 'Add an authorized SSH or ADB key to a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
        kind: z
          .enum(['ssh', 'adb'])
          .describe('Kind of authorized key: an SSH key for SSH-based devices or an ADB key for Android.'),
        key: z.string().describe('The public key authorized to access devices, in OpenSSH authorized_keys format.'),
        label: z.string().optional().describe('Descriptive label for the key.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      { projectId, kind, key, label }: { projectId: string; kind: 'ssh' | 'adb'; key: string; label?: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.keys.create({ projectId, kind, key, label });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteProjectKeyTool(server: McpServer) {
  server.registerTool(
    'delete-project-key',
    {
      title: 'Delete Project Key',
      description: 'Remove an authorized key from a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
        keyId: z.string().describe('Project key identifier.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId, keyId }: { projectId: string; keyId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.projects.keys.delete({ projectId, keyId });
        return toolSuccess({ success: true, message: 'Project key deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetProjectNetworkLogTool(server: McpServer) {
  server.registerTool(
    'get-project-network-log',
    {
      title: 'Get Project Network Log',
      description: 'Get the network monitor log for a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId }: { projectId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.getNetworkLog({ projectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetProjectNetworkStatusTool(server: McpServer) {
  server.registerTool(
    'get-project-network-status',
    {
      title: 'Get Project Network Status',
      description: 'Get the network monitor status for a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ projectId }: { projectId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.getNetworkStatus({ projectId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerPatchProjectSettingsTool(server: McpServer) {
  server.registerTool(
    'patch-project-settings',
    {
      title: 'Patch Project Settings',
      description: 'Update the network/settings configuration for a project.',
      inputSchema: z.object({
        projectId: z.string().describe('Project identifier.'),
        version: z.number().optional().describe('Settings version.'),
        internetAccess: z.boolean().optional().describe('Whether devices in the project have internet access.'),
        connection: z
          .string()
          .optional()
          .describe('UUIDv4 network connection identifier, or null for no VPN connection.'),
        dhcp: z.boolean().optional().describe('Whether DHCP is enabled for the project.'),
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
        projectId,
        version,
        internetAccess,
        connection,
        dhcp,
      }: {
        projectId: string;
        version?: number;
        internetAccess?: boolean;
        connection?: string;
        dhcp?: boolean;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.projects.patchSettings({
          projectId,
          version,
          internetAccess,
          connection,
          dhcp,
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
