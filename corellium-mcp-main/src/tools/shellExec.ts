import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import { getAgent, dropAgent } from '../agentClient';

/**
 * Extract a human-readable result from an agent.shellExec() response. The agent
 * returns a CommandResult-shaped object; shell output typically lands in an
 * `output` field, but we fall back to stringifying whatever we get.
 */
function formatResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    for (const field of ['output', 'stdout', 'result', 'data']) {
      if (typeof obj[field] === 'string') return obj[field] as string;
    }
    return JSON.stringify(result);
  }
  return String(result);
}

export function registerShellExecTool(server: McpServer) {
  server.registerTool(
    'shell-exec',
    {
      title: 'Shell Exec',
      description: [
        'Run a shell command on a device via the Corellium agent and return its output.',
        '',
        '# Agent Notes',
        '- Uses the `@corellium/corellium-api` Agent (`agent.shellExec`), not the REST',
        '  API — the REST/agent endpoints have no shell primitive. The device must be',
        '  powered ON with the agent ready (jailbroken iOS, Android, or Linux).',
        '- `command` runs through the device shell; quote/escape as you would in a shell',
        '  (e.g. `ls -la /var/mobile`, `id`, `cat /etc/hosts`).',
        '- The agent connection is cached per device, so repeated calls are fast.',
        '- For plain file reads/writes prefer `get-file` / `write-file`; use this for',
        '  arbitrary commands, process inspection, and on-device tooling.',
      ].join('\n'),
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to run the command on.'),
        command: z.string().describe('The shell command to execute, e.g. "uname -a".'),
      },
    },
    async ({ instanceId, command }: { instanceId: string; command: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const run = async () => {
          const agent = await getAgent(apiKey, apiHost, instanceId);
          return agent.shellExec(command);
        };

        let result: unknown;
        try {
          result = await run();
        } catch (err) {
          // The cached websocket may have dropped; rebuild once and retry.
          dropAgent(apiKey, apiHost, instanceId);
          result = await run();
        }

        const text = formatResult(result);
        return { content: [{ type: 'text', text: text || '(no output)' }] };
      } catch (error: any) {
        console.error('shell-exec failed:', error?.message || error);
        return { content: [{ type: 'text', text: JSON.stringify({ error: error?.message || String(error) }) }] };
      }
    }
  );
}
