import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetSnapshotTool(server: McpServer) {
  server.registerTool(
    'get-snapshot',
    {
      title: 'Get Instance Snapshot',
      description: 'Get a snapshot of an instance by instance ID and snapshot ID.',
      inputSchema: z.object({
        instanceId: z.string().describe('Instance identifier.'),
        snapshotId: z.string().describe('Snapshot identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, snapshotId }: { instanceId: string; snapshotId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.get({ instanceId, snapshotId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetSnapshotByIdTool(server: McpServer) {
  server.registerTool(
    'get-snapshot-by-id',
    {
      title: 'Get Snapshot By ID',
      description: 'Get a snapshot directly by its snapshot ID.',
      inputSchema: z.object({
        snapshotId: z.string().describe('Snapshot identifier.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ snapshotId }: { snapshotId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.getById({ snapshotId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerPatchSnapshotTool(server: McpServer) {
  server.registerTool(
    'patch-snapshot',
    {
      title: 'Patch Instance Snapshot',
      description: 'Update a snapshot (e.g. rename it) by instance ID and snapshot ID.',
      inputSchema: z.object({
        instanceId: z.string().describe('Instance identifier.'),
        snapshotId: z.string().describe('Snapshot identifier.'),
        name: z.string().describe('New name for the snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, snapshotId, name }: { instanceId: string; snapshotId: string; name: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.patch({ instanceId, snapshotId, name });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerShareSnapshotTool(server: McpServer) {
  server.registerTool(
    'share-snapshot',
    {
      title: 'Share Snapshot',
      description: 'Share a snapshot by setting its sharing type.',
      inputSchema: z.object({
        snapshotId: z.string().describe('Snapshot identifier.'),
        sharingType: z
          .enum(['publicLink', 'domainRestrictedLink', 'passwordPublicLink', 'emailInvite', 'notShared'])
          .describe('Sharing type of the snapshot.'),
        password: z.string().optional().describe('Password for passwordPublicLink sharing.'),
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
        snapshotId,
        sharingType,
        password,
      }: {
        snapshotId: string;
        sharingType: 'publicLink' | 'domainRestrictedLink' | 'passwordPublicLink' | 'emailInvite' | 'notShared';
        password?: string;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.share({ snapshotId, sharingType, password });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerSetSnapshotPermissionsTool(server: McpServer) {
  server.registerTool(
    'set-snapshot-permissions',
    {
      title: 'Set Snapshot Permissions',
      description: 'Set the members permitted to access a shared snapshot.',
      inputSchema: z.object({
        snapshotId: z.string().describe('Snapshot identifier.'),
        members: z.array(z.string()).describe('List of member identifiers granted access to the snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ snapshotId, members }: { snapshotId: string; members: string[] }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.setPermissions({ snapshotId, members });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteSnapshotPermissionsTool(server: McpServer) {
  server.registerTool(
    'delete-snapshot-permissions',
    {
      title: 'Delete Snapshot Permissions',
      description: 'Revoke the given members from accessing a shared snapshot.',
      inputSchema: z.object({
        snapshotId: z.string().describe('Snapshot identifier.'),
        members: z.array(z.string()).describe('List of member identifiers to revoke from the snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ snapshotId, members }: { snapshotId: string; members: string[] }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.snapshots.deletePermissions({ snapshotId, members });
        return toolSuccess({ success: true, message: 'Snapshot permissions deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerAcceptSharedSnapshotTool(server: McpServer) {
  server.registerTool(
    'accept-shared-snapshot',
    {
      title: 'Accept Shared Snapshot',
      description: 'Accept a shared snapshot using its access code.',
      inputSchema: z.object({
        accessCode: z.string().describe('Access code for the shared snapshot.'),
        password: z.string().optional().describe('Password for a password-protected shared snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ accessCode, password }: { accessCode: string; password?: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.accept({ accessCode, password });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetSharedSnapshotsTool(server: McpServer) {
  server.registerTool(
    'get-shared-snapshots',
    {
      title: 'Get Shared Snapshots',
      description: 'List snapshots that have been shared with the authenticated user.',
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_args: Record<string, never>, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.snapshots.getShared();
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteSnapshotByIdTool(server: McpServer) {
  server.registerTool(
    'delete-snapshot-by-id',
    {
      title: 'Delete Snapshot By ID',
      description: 'Delete a snapshot directly by its snapshot ID.',
      inputSchema: z.object({
        snapshotId: z.string().describe('Snapshot identifier.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ snapshotId }: { snapshotId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.snapshots.deleteById({ snapshotId });
        return toolSuccess({ success: true, message: 'Snapshot deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
