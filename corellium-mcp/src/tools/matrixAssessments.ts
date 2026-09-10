import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

const assessmentStatusEnum = z.enum([
  'new',
  'startingMonitoring',
  'monitoring',
  'stoppingMonitoring',
  'readyForTesting',
  'testing',
  'complete',
  'failed',
]);

export function registerGetAssessmentTool(server: McpServer) {
  server.registerTool(
    'get-assessment',
    {
      title: 'Get MATRIX Assessment',
      description: 'Get a single MATRIX assessment by its ID for a given instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Identifier of the instance, used as the MATRIX service-proxy path segment.'),
        assessmentId: z.string().describe('Identifier of the assessment to retrieve.'),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string; assessmentId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.matrix.assessments.get({ instanceId, assessmentId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerUpdateAssessmentTool(server: McpServer) {
  server.registerTool(
    'update-assessment',
    {
      title: 'Update MATRIX Assessment',
      description: 'Update the status of a MATRIX assessment for a given instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Identifier of the instance, used as the MATRIX service-proxy path segment.'),
        assessmentId: z.string().describe('Identifier of the assessment to update.'),
        status: assessmentStatusEnum.describe('New status to set on the assessment.'),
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
        assessmentId,
        status,
      }: { instanceId: string; assessmentId: string; status: z.infer<typeof assessmentStatusEnum> },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.matrix.assessments.update({ instanceId, assessmentId, status });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteAssessmentTool(server: McpServer) {
  server.registerTool(
    'delete-assessment',
    {
      title: 'Delete MATRIX Assessment',
      description: 'Delete a MATRIX assessment by its ID for a given instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('Identifier of the instance, used as the MATRIX service-proxy path segment.'),
        assessmentId: z.string().describe('Identifier of the assessment to delete.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string; assessmentId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.matrix.assessments.delete({ instanceId, assessmentId });
        return toolSuccess({ success: true, message: 'Assessment deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerAddReportModificationTool(server: McpServer) {
  server.registerTool(
    'add-report-modification',
    {
      title: 'Add MATRIX Report Modification',
      description:
        'Add one or more report modifications to a MATRIX assessment report (override a check outcome/severity, or suppress an evidence entry).',
      inputSchema: z.object({
        instanceId: z.string().describe('Identifier of the instance, used as the MATRIX service-proxy path segment.'),
        assessmentId: z.string().describe('Identifier of the assessment whose report is modified.'),
        modifications: z
          .array(
            z.object({
              checkId: z.string().describe('Identifier of the check to modify.'),
              property: z
                .string()
                .describe('Property of the check to modify: "outcome", "severity", or "evidence_<index>".'),
              suppressed: z
                .boolean()
                .optional()
                .describe('For an "evidence_<index>" property, whether the evidence entry is suppressed.'),
              value: z
                .string()
                .optional()
                .describe('New value for the property. Required for "outcome" and "severity".'),
            }),
          )
          .describe('The report modifications to apply.'),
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
        assessmentId,
        modifications,
      }: {
        instanceId: string;
        assessmentId: string;
        modifications: { checkId: string; property: string; suppressed?: boolean; value?: string }[];
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.matrix.assessments.addReportModification({
          instanceId,
          assessmentId,
          reportModificationInput: modifications,
        });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerDeleteReportModificationTool(server: McpServer) {
  server.registerTool(
    'delete-report-modification',
    {
      title: 'Delete MATRIX Report Modification',
      description: 'Remove one or more report modifications from a MATRIX assessment report.',
      inputSchema: z.object({
        instanceId: z.string().describe('Identifier of the instance, used as the MATRIX service-proxy path segment.'),
        assessmentId: z.string().describe('Identifier of the assessment whose report modifications are removed.'),
        modifications: z
          .array(
            z.object({
              checkId: z.string().describe('Identifier of the check whose modification is removed.'),
              property: z.string().describe('Property of the check whose modification is removed.'),
            }),
          )
          .describe('The report modifications to delete.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        assessmentId,
        modifications,
      }: {
        instanceId: string;
        assessmentId: string;
        modifications: { checkId: string; property: string }[];
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.matrix.assessments.deleteReportModification({
          instanceId,
          assessmentId,
          deleteModificationInput: modifications,
        });
        return toolSuccess({ success: true, message: 'Report modification(s) deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
