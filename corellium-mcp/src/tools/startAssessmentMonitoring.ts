import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerStartAssessmentMonitoringTool(server: McpServer) {
  server.registerTool(
    'start-assessment-monitoring',
    {
      title: 'Start Assessment Monitoring',
      description: `
      Start monitoring an assessment.
      The assessment must be created before monitoring can be started.
      The assessment ID is the ID of the assessment to monitor. You can find the assessment ID by calling the 'list-assessments' tool.

      # Agent Notes
      - This call returning successfully does not mean monitoring started. It is
        asynchronous: poll 'list-assessments' (or get the assessment) and watch 'status'
        move from "startingMonitoring" to "monitoring". A status of "failed" here usually
        means the device could not be instrumented, most often because it is not rooted or
        has fewer than 4 cores. Both are fixed at device-creation time and cannot be
        changed on an existing device.
      - Once status is "monitoring", exercise the app with 'send-input'. MATRIX reports
        only what the app actually does, so monitoring an idle app produces an empty
        report. This is the most common cause of a successful-but-useless assessment.
      - Then call 'stop-assessment-monitoring' before 'run-matrix-test'.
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
        await client.matrix.assessments.start({ instanceId, assessmentId });
        return toolSuccess({ success: true, assessmentId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
