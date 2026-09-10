import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerStopAssessmentMonitoringTool(server: McpServer) {
  server.registerTool(
    'stop-assessment-monitoring',
    {
      title: 'Stop Assessment Monitoring',
      description: `
      Stop monitoring an assessment.
      The assessment must be created before monitoring can be started.
      The assessment ID is the ID of the assessment to monitor. You can find the assessment ID by calling the 'list-assessments' tool.
      After stopping monitoring, you can get the results of the assessment by calling the 'run-assessment-tests' tool.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        assessmentId: z.string().describe('The ID of the assessment to monitor. Must be a valid assessment ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, assessmentId }: { instanceId: string; assessmentId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.matrix.assessments.stop({ instanceId, assessmentId });
        return toolSuccess({ success: true, assessmentId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
